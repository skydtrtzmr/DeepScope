import { wikiLabel } from '@/lib/wiki-label';
import { defaultBase } from '@/lib/app-config';
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, useSyncExternalStore, type AnchorHTMLAttributes, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';

/**
 * The newer static URL validation API is unavailable in the older Chromium
 * runtime used by some supported browsers. Use the broadly supported URL
 * constructor instead.
 */
export function canParseUrl(input: string | URL, base?: string | URL): boolean {
  try {
    new URL(input, base);
    return true;
  } catch {
    return false;
  }
}

export type Page = { id: string; title: string; folder_id: string; date?: string; tags?: string[] };
export type Folder = { id: string; title: string; parent_id: string | null; kind?: string };
export type Body = { id: string; title: string; type: string; body_md: string | null; folder_id?: string; frontmatter?: Record<string, unknown>; display_fields?: string[] | null };
type DimensionHint = { field: string; value: string };
export type NeighborNode = Body & { dimension_hint?: DimensionHint; subject?: { id: string; title: string } | null };
export function subjectKey(page: { folder_id?: string; type?: string; subject?: NeighborNode['subject'] }) {
  if (page.subject) return page.subject.id;
  if (page.folder_id) return '/' + (page.folder_id.split('/').filter(Boolean)[0] ?? '');
  return page.type ?? 'entity';
}
export type NeighborPage = { nodes: NeighborNode[]; edges: { source: string; target: string; type: string }[]; more: boolean; total?: number };
export type ChildrenResponse = { folder_titles?: Record<string, string>; folder: string; groups?: { value: string; count: number }[]; folders: Folder[]; pages: Page[]; page_total: number; page_has_more: boolean; sort?: { field: string; order: string } };
export type BacklinksResponse = { id: string; sources: { id: string; title: string; type: string }[] };
export type SearchHit = {
  kind: 'page' | 'folder';
  id: string;
  title: string;
  title_marked: string;
  excerpt: string;
  folder_id: string | null;
};
export type SearchResponse = { results: SearchHit[]; total: number };
export type DimensionsResponse = { scope: string; chain: string[]; min_group_size?: number; fields: { field: string; values: { value: string; count: number }[] }[] };
export type ScopeGraphResponse = {
  count: number;
  subgraph: { nodes: { id: string; title: string; folder_id?: string; dimension_hint?: DimensionHint; classification?: { subject?: boolean; folder: string; field: string; value: string; count: number } }[]; represented?: number; edges: { source: string; target: string; count?: number }[]; truncated: boolean };
};
export type DimensionValueResponse = ScopeGraphResponse & {
  field: string;
  value: string;
  scope: string;
  source_node?: { id: string; title: string };
  groups: { folder: string; title: string; pages: { id: string; title: string; date?: string | null }[] }[];
};
export type DimensionPath = [field: string, value: string][];
export type Location = { knowledge: string | null; folder: string | null; page: string | null; dimension: string | null; value: string | null; scope: string | null; path: DimensionPath; matchFirstAny: boolean; sourceNode: string; subtree: boolean; key: string; canGoBack: boolean; canGoForward: boolean };

export const domainBase = defaultBase + '/api/domain/';
export const base = defaultBase + '/api/knowledge/domains';
// Snapshot data only changes on rebuild, so revisits within one session are served from memory.
export const fresh = 60_000;
// Dimension config lives in config.db and takes effect on write (mtime invalidation), so only short-cache it.
export const dimensionFresh = 5_000;
export const PAGE_SIZE = 50;

export async function read<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error((await response.json()).detail || '知识库读取失败');
  return response.json();
}

export function address(domain: string, id: string, folder = false) {
  return '?' + new URLSearchParams({ knowledge: domain, [folder ? 'folder' : 'page']: id });
}

export function configAddress(domain?: string, folder?: string) {
  const params = new URLSearchParams({ 'knowledge-config': '' });
  if (domain !== undefined) params.set('domain', domain);
  if (folder !== undefined) params.set('folder', folder);
  return '?' + params;
}

export function dimensionAddress(domain: string, field: string, value: string, scope?: string, path: DimensionPath = [], matchFirstAny = false, sourceNode = '', subtree = false) {
  const params: Record<string, string> = { knowledge: domain, dimension: field, value };
  if (scope) params.scope = scope;
  if (path.length) params.path = JSON.stringify(path);
  if (matchFirstAny) params.match_first_any = 'true';
  if (sourceNode) params.source_node = sourceNode;
  if (subtree) params.subtree = 'true';
  return '?' + new URLSearchParams(params);
}

export function classificationAddress(domain: string, folder: string, path: DimensionPath, matchFirstAny = false, sourceNode = '', subtree = false) {
  if (!path.length) {
    const params = new URLSearchParams({ knowledge: domain, subject: folder });
    if (!subtree) params.set('subtree', 'false');
    if (sourceNode) params.set('source_node', sourceNode);
    return '?' + params;
  }
  const [field, value] = path[path.length - 1];
  return dimensionAddress(domain, field, value, folder.replace(/^\/+|\/+$/g, ''), path, matchFirstAny, sourceNode, subtree);
}

function readDimensionPath(raw: string | null): DimensionPath {
  try {
    const path = JSON.parse(raw ?? '[]');
    return Array.isArray(path) && path.every(p => Array.isArray(p) && p.length === 2 && p.every(v => typeof v === 'string')) ? path : [];
  } catch { return []; }
}

type HistoryEntry = { trail: string; index: number; id: string };
const historyKey = 'deepscopeKnowledge';
const listeners = new Set<() => void>();
const scrollPositions = new Map<string, number>();
const makeId = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');

function ensureHistoryEntry(): HistoryEntry {
  const marker = history.state?.[historyKey] as HistoryEntry | undefined;
  if (marker) return marker;
  const id = makeId();
  const first = { trail: id, index: 0, id };
  history.replaceState({ ...history.state, [historyKey]: first }, '');
  return first;
}

function storedLastIndex(marker: HistoryEntry) {
  try {
    return Math.max(marker.index, Number(sessionStorage.getItem(historyKey + ':' + marker.trail)) || 0);
  } catch {
    return marker.index;
  }
}

let entry = ensureHistoryEntry();
let lastIndex = storedLastIndex(entry);
history.scrollRestoration = 'manual';

function readLocation(): Location {
  const params = new URLSearchParams(location.search);
  return {
    knowledge: params.get('knowledge'),
    folder: params.get('folder'),
    page: params.get('page'),
    dimension: params.get('dimension'),
    value: params.get('value'),
    scope: params.get('subject') || params.get('scope'),
    path: readDimensionPath(params.get('path')),
    matchFirstAny: params.get('match_first_any') === 'true',
    sourceNode: params.get('source_node') ?? '',
    subtree: params.has('subtree') ? params.get('subtree') === 'true' : params.has('subject'),
    key: entry.id,
    canGoBack: entry.index > 0,
    canGoForward: entry.index < lastIndex,
  };
}

let currentLocation = readLocation();
function publishLocation() {
  currentLocation = readLocation();
  listeners.forEach(fn => fn());
}

function saveScroll() {
  const main = document.querySelector('.knowledge-layout main');
  if (main) scrollPositions.set(entry.id, main.scrollTop);
}

window.addEventListener('popstate', () => {
  saveScroll();
  const next = ensureHistoryEntry();
  if (next.trail !== entry.trail) lastIndex = storedLastIndex(next);
  entry = next;
  publishLocation();
});

export function navigate(to: string) {
  const destination = new URL(to, location.href);
  if (destination.href === location.href) return;
  saveScroll();
  const next = { trail: entry.trail, index: entry.index + 1, id: makeId() };
  history.pushState({ ...history.state, [historyKey]: next }, '', destination);
  entry = next;
  lastIndex = next.index;
  try { sessionStorage.setItem(historyKey + ':' + entry.trail, String(lastIndex)); } catch { /* keep the in-memory trail */ }
  publishLocation();
}

export function stepHistory(direction: -1 | 1) {
  if (direction < 0 ? currentLocation.canGoBack : currentLocation.canGoForward) history.go(direction);
}

function subscribeLocation(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

export function useLocation() {
  return useSyncExternalStore(subscribeLocation, () => currentLocation);
}

export const htmlAnchorPrefix = 'knowledge-html-';

export function scrollToKnowledgeAnchor(container: HTMLElement, fragment: string, prefix = '') {
  if (!fragment) return false;
  let id = fragment;
  try { id = decodeURIComponent(fragment); } catch { /* Keep malformed fragments literal. */ }
  const anchor = container.querySelector('#' + CSS.escape(prefix + id))
    ?? container.querySelector('#' + CSS.escape(prefix + htmlAnchorPrefix + id))
    ?? (prefix ? container.querySelector('#' + CSS.escape(htmlAnchorPrefix + id)) : null);
  if (!anchor) return false;
  for (let details = anchor.parentElement?.closest('details'); details && container.contains(details); details = details.parentElement?.closest('details')) {
    details.open = true;
  }
  anchor.scrollIntoView({ block: 'start' });
  return true;
}

export function restoreScroll(key: string, element: HTMLElement | null) {
  if (!element) return;
  const saved = scrollPositions.get(key);
  if (saved === undefined && scrollToKnowledgeAnchor(element, location.hash.slice(1))) return;
  element.scrollTop = saved ?? 0;
}

export function pageQuery(domain: string, folder: boolean, id: string) {
  return {
    queryKey: ['page', domain, folder, id], staleTime: fresh,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      read<Body>(base + '/' + encodeURIComponent(domain) + '/page?' + new URLSearchParams({ id, folder: String(folder) }), signal),
  };
}

export function useFolderTitle(domain: string, folderId: string) {
  const query = useQuery({ ...pageQuery(domain, true, folderId), enabled: folderId !== '/' });
  if (folderId === '/') return '根目录';
  return query.data?.title || '目录';
}

export function neighborsQuery(domain: string, id: string) {
  return {
    queryKey: ['snapshot-neighbors', domain, id], initialPageParam: 0, staleTime: fresh,
    queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
      read<NeighborPage>(base + '/' + encodeURIComponent(domain) + '/neighbors?' + new URLSearchParams({ id, offset: String(pageParam) }), signal),
    getNextPageParam: (last: NeighborPage, all: NeighborPage[]) => last.more ? all.reduce((n, p) => n + p.nodes.length, 0) : undefined,
  };
}

export function backlinksQuery(domain: string, id: string) {
  return {
    queryKey: ['backlinks', domain, id], staleTime: fresh,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      read<BacklinksResponse>(base + '/' + encodeURIComponent(domain) + '/backlinks?' + new URLSearchParams({ id }), signal),
  };
}

export function searchQuery(domain: string, q: string, limit = 12) {
  return {
    queryKey: ['search', domain, q, limit], staleTime: fresh,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      read<SearchResponse>(base + '/' + encodeURIComponent(domain) + '/search?' + new URLSearchParams({ q, limit: String(limit) }), signal),
  };
}

export function childrenQuery(domain: string, folderId: string, order: string[] = [], branch: string[] = [], path: DimensionPath = [], matchFirstAny = false, sourceNode = '') {
  return {
    queryKey: ['children', domain, folderId, order, branch, path, matchFirstAny, sourceNode], initialPageParam: 0, staleTime: fresh,
    queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
      read<ChildrenResponse>(base + '/' + encodeURIComponent(domain) + '/children?' + new URLSearchParams({ folder: folderId, ...(folderId === '/' && pageParam === 0 ? { include_folder_titles: 'true' } : {}), order: JSON.stringify(order), branch: JSON.stringify(branch), path: path.length ? JSON.stringify(path) : '', match_first_any: String(matchFirstAny), source_node: sourceNode, offset: String(pageParam), limit: String(PAGE_SIZE) }), signal),
    getNextPageParam: (last: ChildrenResponse, all: ChildrenResponse[]) => last.page_has_more ? all.reduce((n, p) => n + p.pages.length, 0) : undefined,
  };
}

export function dimensionsQuery(domain: string, scope: string) {
  return {
    queryKey: ['dimensions', domain, scope], staleTime: dimensionFresh,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      read<DimensionsResponse>(base + '/' + encodeURIComponent(domain) + '/dimensions?' + new URLSearchParams({ scope }), signal),
  };
}

export function dimensionValueQuery(domain: string, field: string, value: string, scope: string, path: DimensionPath = [], matchFirstAny = false, graphOrders: Record<string, string[]> = {}, sourceNode = '', subtree = false) {
  return {
    queryKey: ['dimension-value', domain, field, value, scope, path, matchFirstAny, graphOrders, sourceNode, subtree], staleTime: dimensionFresh,
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      read<DimensionValueResponse>(base + '/' + encodeURIComponent(domain) + '/dimension-value?' + new URLSearchParams({ field, value, scope, path: path.length ? JSON.stringify(path) : '', match_first_any: String(matchFirstAny), graph_orders: JSON.stringify(graphOrders), source_node: sourceNode, subtree: String(subtree) }), signal),
  };
}

// Incremental name index, fed by every children fetch. Lets wiki/internal links resolve without
// loading the whole directory; unknown names fall back to the page id (which equals the filename stem).
const pageNames = new Map<string, string>();
const folderPaths = new Set<string>();

export function registerChildren(res: ChildrenResponse) {
  for (const f of res.folders) folderPaths.add(f.id);
  for (const p of res.pages) pageNames.set(p.id.toLowerCase(), p.id);
}

export function useChildren(domain: string, folderId: string, order: string[] = [], branch: string[] = [], enabled = true, path: DimensionPath = [], matchFirstAny = false, sourceNode = '') {
  const query = useInfiniteQuery({ ...childrenQuery(domain, folderId, order, branch, path, matchFirstAny, sourceNode), enabled });
  useEffect(() => {
    for (const res of query.data?.pages ?? []) registerChildren(res);
  }, [query.data]);
  return query;
}

export function resolvePageId(name: string): string | undefined {
  return pageNames.get(name.toLowerCase());
}

export function isFolderPath(path: string): boolean {
  return folderPaths.has(path);
}

export function attachmentUrl(href: string, prefix?: string | null) {
  if (!prefix || /^(?:[a-z][a-z\d+.-]*:|\/\/|[?#])/i.test(href)) return null;
  const path = '/' + href.replace(/^(?:\.\.?\/)+/, '').replace(/^\//, '');
  const url = new URL(path, 'https://knowledge.local');
  if (!url.pathname.startsWith(prefix + '/')) return null;
  return defaultBase + url.pathname + url.search + url.hash;
}

export function localAttachmentDownload(href: string, prefix: string | null | undefined, filename: string | boolean) {
  if (!prefix || !canParseUrl(href, window.location.href)) return;
  const file = attachmentUrl(href, prefix);
  const url = new URL(file ?? href, window.location.href);
  const root = new URL(defaultBase + prefix + '/', window.location.href);
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname)) return;
  url.searchParams.set('download', 'true');
  if (typeof filename === 'string' && filename) url.searchParams.set('filename', filename);
  return file && !defaultBase ? url.pathname + url.search + url.hash : url.href;
}

export function useKnowledgeLinks(domain: string, folder?: string | null) {
  const attachmentPrefix = useQuery({
    queryKey: ['knowledge-attachments'],
    staleTime: Infinity,
    retry: false,
    queryFn: ({ signal }) => read<{ url_path: string | null }>(defaultBase + '/api/knowledge/attachments', signal),
  }).data?.url_path;
  const link = useCallback((href: string) => {
    const file = attachmentUrl(href, attachmentPrefix);
    if (file) return file;
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|[?#])/i.test(href)) return href;
    const url = new URL(href, 'https://knowledge.local' + (folder || '/').replace(/\/$/, '') + '/');
    const path = decodeURIComponent(url.pathname);
    const name = path.split('/').pop()?.replace(/\.(md|html)$/i, '') || '';
    const folderPath = path.replace(/\/index(?:\.md|\.html)?$|\/$/i, '') || '/';
    if (href.startsWith('/') && !/\.(md|html)$/i.test(path) && !isFolderPath(folderPath)) return href;
    const pageId = resolvePageId(name);
    if (pageId) return address(domain, pageId) + url.hash;
    if (isFolderPath(folderPath)) return address(domain, folderPath, true) + url.hash;
    return address(domain, name) + url.hash;
  }, [domain, folder, attachmentPrefix]);
  return { link, attachmentPrefix };
}

// Warm the cache while the pointer rests on a link, so the click itself is instant.
export function prefetch(queryClient: ReturnType<typeof useQueryClient>, domain: string, to: string) {
  const params = new URLSearchParams(to);
  const field = params.get('dimension'), value = params.get('value');
  if (field && value !== null) {
    void queryClient.prefetchQuery(dimensionValueQuery(domain, field, value, params.get('scope') ?? '', readDimensionPath(params.get('path')),
      params.get('match_first_any') === 'true', {}, params.get('source_node') ?? '', params.get('subtree') === 'true'));
    return;
  }
  const folder = !params.has('page');
  const id = params.get(folder ? 'folder' : 'page');
  if (!id) return;
  void queryClient.prefetchQuery(pageQuery(domain, folder, id));
  if (folder) void queryClient.prefetchInfiniteQuery(childrenQuery(domain, id));
  else void queryClient.prefetchInfiniteQuery(neighborsQuery(domain, id));
}

const LinkPreview = lazy(() => import('./knowledge-link-preview'));

export function Link({ to, domain, ...rest }: { to: string; domain: string } & Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'>) {
  const queryClient = useQueryClient();
  const previewId = useId();
  const timer = useRef<number | undefined>(undefined);
  const [preview, setPreview] = useState<{ host: HTMLElement; style: CSSProperties } | null>(null);
  const target = rest.download == null || rest.download === false ? knowledgePageTarget(to) : undefined;
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setPreview(null);
  }, []);
  useEffect(() => {
    close();
    return () => window.clearTimeout(timer.current);
  }, [to, close]);
  useEffect(() => {
    if (!preview) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    const onScroll = (event: Event) => {
      if (!(event.target instanceof Element && event.target.closest('.knowledge-link-preview'))) close();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [preview, close]);

  if (/^(?:https?:|\/\/)/i.test(to) && canParseUrl(to, window.location.href)
      && new URL(to, window.location.href).origin !== window.location.origin) {
    return <a {...rest} href={to} target="_blank" rel="noopener noreferrer" />;
  }
  const internal = to.startsWith('?') || to.startsWith('#');
  const warm = () => { if (to.startsWith('?')) prefetch(queryClient, target?.domain ?? domain, to); };
  const open = (anchor: HTMLAnchorElement) => {
    if (!target) return;
    window.clearTimeout(timer.current);
    if (preview) return;
    timer.current = window.setTimeout(() => {
      const host = anchor.closest<HTMLElement>('.knowledge-reader');
      if (!host) return;
      const rect = anchor.getBoundingClientRect();
      const width = Math.min(384, window.innerWidth - 16);
      const below = window.innerHeight - rect.bottom - 14;
      const above = rect.top - 14;
      const flip = below < 240 && above > below;
      setPreview({ host, style: {
        width,
        left: Math.max(8, Math.min(rect.left, window.innerWidth - width - 8)),
        top: flip ? rect.top - 6 : rect.bottom + 6,
        maxHeight: Math.min(280, flip ? above : below),
        transform: flip ? 'translateY(-100%)' : undefined,
      } });
    }, 320);
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    if (preview) timer.current = window.setTimeout(close, 180);
  };
  return <>
    <a {...rest} href={to}
      aria-describedby={preview && target ? [rest['aria-describedby'], previewId].filter(Boolean).join(' ') : rest['aria-describedby']}
      onPointerEnter={e => { rest.onPointerEnter?.(e); if (e.pointerType === 'mouse') open(e.currentTarget); }}
      onPointerLeave={e => { rest.onPointerLeave?.(e); if (e.pointerType === 'mouse') leave(); }}
      onMouseEnter={e => { rest.onMouseEnter?.(e); warm(); }}
      onFocus={e => { rest.onFocus?.(e); warm(); if (e.currentTarget.matches(':focus-visible')) open(e.currentTarget); }}
      onBlur={e => { rest.onBlur?.(e); close(); }}
      onClick={e => {
        rest.onClick?.(e);
        close();
        if (!internal || rest.download || (rest.target && rest.target !== '_self') || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        navigate(to);
      }} />
    {preview && target && createPortal(
      <div id={previewId} className="knowledge-link-preview" role="tooltip" style={preview.style}
        onPointerEnter={() => window.clearTimeout(timer.current)} onPointerLeave={leave}>
        <Suspense fallback={<p>正在加载预览…</p>}>
          <LinkPreview {...target} />
        </Suspense>
      </div>, preview.host)}
  </>;
}

export function knowledgePageTarget(href: string) {
  if (!href || href.startsWith('#') || !canParseUrl(href, window.location.href)) return;
  const target = new URL(href, window.location.href);
  const readerPath = (path: string) => path.replace(/\/index\.html$/, '/');
  if (target.origin !== window.location.origin || readerPath(target.pathname) !== readerPath(window.location.pathname)) return;
  const domain = target.searchParams.get('knowledge');
  const pageId = target.searchParams.get('page');
  if (domain && pageId) return { domain, pageId };
}

export function useDimensionValueLabel(domain: string, folder: string, value: string) {
  const { link } = useKnowledgeLinks(domain, folder);
  const wikiLink = /^\[\[([^\[\]|]+)(?:\|([^\[\]]*))?\]\]$/.exec(value.trim());
  const href = wikiLink?.[1].trim();
  const alias = wikiLink?.[2]?.trim();
  let target;
  if (href && !alias) {
    try {
      target = knowledgePageTarget(href) ?? knowledgePageTarget(link(href));
    } catch { /* Fall back to the label for malformed targets. */ }
  }
  const page = useQuery({ ...pageQuery(target?.domain ?? domain, false, target?.pageId ?? ''), enabled: !!target, retry: false });
  return alias || wikiLabel(page.data?.title?.trim() || value);
}

export function PageTitleLink({ domain, to, pageId, label, readOnly = false, id }: { domain: string; to: string; pageId: string; label: string; readOnly?: boolean; id?: string }) {
  const page = useQuery({ ...pageQuery(domain, false, pageId), retry: false });
  const title = page.data?.title?.trim() || label;
  return readOnly ? <>{title}</> : <Link domain={domain} to={to} id={id}>{title}</Link>;
}
