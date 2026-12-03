import { useGraphPreferences } from './graph-preferences';
import { pageNode, edgeKey, entityGraph, type Batch } from './graph-data';
import { ArrowLeft, ArrowRight, BookOpen, ChevronRight, Globe, FileText, Folder, Layers, List, Moon, Network, Sun, Tag } from 'lucide-react';
import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, createElement, type ReactNode } from 'react';
import { keepPreviousData, useInfiniteQuery, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { Root, Parent, PhrasingContent } from 'mdast';
import { ExplorerCanvas, GraphDarkMode } from '../graph/explorer-canvas';
import type { Projection, ViewNode } from '@/types/graph-view';
import {
  address, base, fresh, isFolderPath, Link, navigate, neighborsQuery, pageQuery,
  read, resolvePageId, restoreScroll, stepHistory, useLocation, type Body, type NeighborPage,
} from './util';
import { AggregationPanel, AggregationPreferences, useAggregation, useAggregationOrders, useSubjectColors, useRelatedExpansionThreshold } from './aggregation-preferences';
import { LocalGraphExplorer, type GraphSettings, type LocalGraphHierarchy } from './local-graph-explorer';
import { DirectoryTree } from './directory-tree';
import { FolderListing } from './folder-listing';
import { relatedDirectory, type RelatedDirectory } from './related-page-tree';
import { DimensionValue, FolderScopeGraph } from './dimensions';
import { SearchButton, SearchOverlay } from './search';
import './snapshot-reader.css';

type TocEntry = { depth: number; text: string; id: string };

// Visible text of a Markdown heading line, without inline markers.
function inlineText(line: string): string {
  return line
    .replace(/\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]/g, (_m, url: string, label?: string) => label ?? url)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim();
}

// A page title heading is rendered separately, so drop a matching leading Markdown H1,
// exactly as the Quartz page renderer does.
function stripTitle(source: string, title: string): string {
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const match = lines[i].match(/^#\s+(.+?)\s*#*\s*$/);
    if (match && inlineText(match[1]) === title.trim()) {
      lines.splice(i, 1);
      return lines.join('\n');
    }
    return source;
  }
  return source;
}

// Table of contents entries plus the heading-text -> anchor-id map used when rendering headings.
function buildToc(source: string): { entries: TocEntry[]; ids: Map<string, string> } {
  const entries: TocEntry[] = [];
  const ids = new Map<string, string>();
  const used = new Set<string>();
  let fence = false;
  for (const line of source.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const match = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const text = inlineText(match[2]);
    if (!text) continue;
    const base = text.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-') || 'h';
    let id = base;
    let n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    entries.push({ depth: match[1].length, text, id });
    ids.set(text, id);
  }
  return { entries, ids };
}

function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && 'props' in node) return textOf((node as { props?: { children?: ReactNode } }).props?.children);
  return '';
}

// Convert Wiki links in Markdown text nodes, preserving fenced code and inline code.
function wikiLinks() {
  return (tree: Root) => {
    function walk(parent: Parent) {
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i];
        if (node.type === 'link' || node.type === 'linkReference') continue;
        if ('children' in node) { walk(node); continue; }
        if (node.type !== 'text') continue;
        const parts: PhrasingContent[] = [];
        let end = 0;
        for (const match of node.value.matchAll(/\[\[([^\[\]\n]+)\]\]/g)) {
          const [url, label] = match[1].split('|');
          parts.push({ type: 'text', value: node.value.slice(end, match.index) }, { type: 'link', url: url.trim(), children: [{ type: 'text', value: label || url }] });
          end = match.index! + match[0].length;
        }
        if (parts.length) {
          parts.push({ type: 'text', value: node.value.slice(end) });
          parent.children.splice(i, 1, ...parts);
          i += parts.length - 1;
        }
      }
    }
    walk(tree);
  };
}
const remarkPlugins = [remarkGfm, wikiLinks];

function Chart({ source }: { source: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    setError('');
    async function draw() {
      const option = JSON.parse(source);
      if (!option || typeof option !== 'object' || Array.isArray(option)) throw new Error('配置应为 JSON 对象');
      const echarts = await import('echarts');
      if (disposed || !host.current) return;
      const chart = echarts.init(host.current);
      const observer = new ResizeObserver(() => chart.resize());
      cleanup = () => { observer.disconnect(); chart.dispose(); };
      chart.setOption(option);
      observer.observe(host.current);
    }
    draw().catch(e => { if (!disposed) setError(String(e.message)); });
    return () => { disposed = true; cleanup(); };
  }, [source]);
  return <figure>{error && <p role="alert">图表配置错误 · {error}</p>}<div hidden={!!error} ref={host} className="knowledge-chart" aria-label="ECharts 图表" /></figure>;
}

function attachmentUrl(href: string, prefix?: string | null) {
  if (!prefix || href.startsWith('//')) return null;
  const path = '/' + href.replace(/^(?:\.\.?\/)+/, '').replace(/^\//, '');
  if (!path.startsWith(prefix + '/')) return null;
  const url = new URL(path, 'https://knowledge.local');
  return url.pathname.startsWith(prefix + '/') ? url.pathname + url.search + url.hash : null;
}

// Markdown parsing is the costliest render step: skip it unless the text or link resolution changes.
const Article = memo(function Article({ source, domain, link, ids, attachmentPrefix }: { source: string; domain: string; link: (href: string) => string; ids: Map<string, string>; attachmentPrefix?: string | null }) {
  const heading = (tag: string) => ({ children }: { children?: ReactNode }) =>
    createElement(tag, { id: ids.get(textOf(children)) }, children);
  return <ReactMarkdown remarkPlugins={remarkPlugins} components={{
    h1: heading('h1'), h2: heading('h2'), h3: heading('h3'), h4: heading('h4'),
    a: ({ href, children }) => {
      const file = attachmentUrl(href || '', attachmentPrefix);
      return <Link domain={domain} to={file || link(href || '')} download={file ? true : undefined}>{children}</Link>;
    },
    img: ({ node: _node, src, alt, ...props }) =>
      <img {...props} alt={alt ?? ''} src={attachmentUrl(src || '', attachmentPrefix) || src} />,
    pre: ({ node, children }) => {
      const code = node?.children[0];
      if (code?.type === 'element' && code.tagName === 'code' && Array.isArray(code.properties.className) && code.properties.className.includes('language-echarts')) {
        return <Chart source={code.children.map(c => c.type === 'text' ? c.value : '').join('')} />;
      }
      return <pre>{children}</pre>;
    },
  }}>{source}</ReactMarkdown>;
});

// Local graph, top of the right sidebar (Quartz graph widget).
// Neighbours are aggregated (not filtered): grouped into one node per value of the
type GroupPage = NeighborPage & { groups: {value:string;label:string;count:number;path?:string[]}[] };
const groupResults = (queries: UseQueryResult<GroupPage>[]) => ({ pages: queries.map(q => q.data), error: queries.find(q=>q.error)?.error?.message });

function RelatedList({ tree, domain, directions, defaultOpen, depth = 0 }: {
  tree: RelatedDirectory; domain: string; directions: Map<string, number>; defaultOpen: boolean; depth?: number;
}) {
  const indent = depth * 14;
  return <ul className={depth === 0 ? 'dir-tree related-tree' : 'dir-children related-tree'}
    style={{ '--dir-guide': `${indent - 5}px` } as React.CSSProperties}>
    {tree.groups.map(group => <li key={group.id}><details open={defaultOpen}>
      <summary className="dir-row dir-group-row related-group-row" style={{ paddingLeft: indent }}>
        <span className="dir-group-chevron"><ChevronRight size={15} aria-hidden="true" /></span>
        {group.field ? <Layers className="dir-icon dir-group-icon" size={14} aria-hidden="true" /> :
          group.id === '标签' ? <Tag className="dir-icon related-subject-icon" size={15} aria-hidden="true" /> :
            <Folder className="dir-icon related-subject-icon" size={15} aria-hidden="true" />}
        <span className="dir-link" title={group.field ? group.field + '：' + group.title : group.title}>{group.field && group.field + '：'}{group.title}</span>
        <span className="dir-group-count" aria-label={group.count + ' 个条目'}>{group.count}</span>
      </summary>
      <RelatedList tree={group.children} domain={domain} directions={directions} defaultOpen={defaultOpen} depth={depth + 1} />
    </details></li>)}
    {tree.pages.map(page => {
      const direction = ['', '引用', '被引用', '双向'][directions.get(page.id) ?? 0];
      return <li key={page.id} className="dir-row related-page-row" style={{ paddingLeft: indent }}>
        <span className="dir-chevron-placeholder" />
        <FileText className="dir-icon" size={15} aria-hidden="true" />
        <Link className="dir-link" title={page.title} domain={domain} to={address(domain, page.id)}>{page.title}</Link>
        {direction && <span className="related-direction">{direction}</span>}
      </li>;
    })}
  </ul>;
}

// Related nodes are grouped from the current page's neighbors.
function Related({ domain, page }: { domain: string; page: Body }) {
  const [selected, select] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [useGroups, setGrouped] = useState(true);
  const [hierarchy, setHierarchy] = useState<LocalGraphHierarchy>(() =>
    localStorage.getItem('knowledge-local-graph-hierarchy') === 'full' ? 'full' : 'compact');
  const [extra, setExtra] = useState<Batch[]>([]);
  const [generation, resetGeneration] = useState(0);
  const [limits, setLimits] = useState<Record<string,number>>({});
  const prefs = useGraphPreferences(domain).data;
  const batch = prefs?.batch ?? 5;
  function reset() {
    select(null); setExpanded(new Set()); setExtra([]); setLimits({}); setGrouped(true); resetGeneration(n=>n+1);
  }
  function changeHierarchy(next: LocalGraphHierarchy) {
    setHierarchy(next);
    localStorage.setItem('knowledge-local-graph-hierarchy', next);
    setExpanded(new Set());
    setLimits({});
  }
  const modal = useRef<HTMLDialogElement>(null);
  const [enlarged, enlarge] = useState(false);
  const colors = useSubjectColors(domain);
  const query = useInfiniteQuery(neighborsQuery(domain, page.id));
  const { order, query: dims } = useAggregation(domain, page.folder_id ?? '/');
  const orders = useAggregationOrders();
  const groupOrderKey = JSON.stringify(orders);
  const orderKey = JSON.stringify(order);
  const related = useMemo(() => query.data?.pages.flatMap(p => p.nodes) ?? [], [query.data]);
  const relations = useMemo(() => query.data?.pages.flatMap(p => p.edges) ?? [], [query.data]);
  useEffect(()=>{ setExpanded(new Set()); setLimits({}); },[orderKey,groupOrderKey]);
  const paths = useMemo(()=>['[]', ...expanded], [expanded]);
  const requests = useMemo(()=>paths.flatMap(key=>Array.from({length:limits[key] ?? 1},(_,i)=>({key,offset:i*batch}))),[paths,limits,batch]);
  const response = useQueries({queries:requests.map(({key,offset})=>({
    queryKey:['local-groups',domain,page.id,hierarchy,groupOrderKey,key,offset,batch,dims.data?.min_group_size],
    enabled: !dims.isPending,
    queryFn: async ({signal}: {signal:AbortSignal}) => {
      const res=await fetch(base+'/'+encodeURIComponent(domain)+'/neighbor-groups',{method:'POST',signal,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:page.id,fields:order,orders,path:JSON.parse(key),hierarchy,limit:batch,offset,minimum:dims.data?.min_group_size ?? 1})});
      if (!res.ok) throw new Error('分类成员查询失败');
      return await res.json() as GroupPage;
    },staleTime:60000
  })),combine:groupResults});
  const result = useMemo(()=>{
    const merged = new Map<string,GroupPage>();
    requests.forEach(({key},i)=>{
      const part=response.pages[i];
      if (!part) return;
      const previous=merged.get(key);
      merged.set(key,previous ? {...part,nodes:[...previous.nodes,...part.nodes],edges:[...previous.edges,...part.edges]} : part);
    });
    return {pages:paths.map(key=>merged.get(key)),error:response.error};
  },[paths,requests,response.pages,response.error]);
  const relatedTree = useMemo(() => relatedDirectory(related, JSON.parse(orderKey), dims.data?.min_group_size ?? 1),
    [related, orderKey, dims.data?.min_group_size]);
  const directions = useMemo(() => {
    const result = new Map<string, number>();
    for (const edge of relations) {
      const outgoing = edge.source === page.id;
      const id = outgoing ? edge.target : edge.source;
      result.set(id, (result.get(id) ?? 0) | (outgoing ? 1 : 2));
    }
    return result;
  }, [relations, page.id]);
  const view = useMemo<Projection>(() => {
    const nodes: ViewNode[] = [];
    const edges: Projection['edges'] = [];
    const seen = new Set<string>();
    function addEntity(page: Body, depth: number, parentId?: string) {
      if (seen.has(page.id)) return;
      seen.add(page.id);
      nodes.push(pageNode(page, depth, parentId));
    }
    function membership(parent: string, child: string) {
      edges.push({ id: JSON.stringify(['membership', parent, child]), source: parent, target: child, kind: 'membership' });
    }
    const allEdges = new Map<string,NeighborPage['edges'][number]>();
    function branch(key:string, parent:string, depth:number) {
      const slice=result.pages[paths.indexOf(key)];
      if (!slice) return;
      for (const n of slice.nodes) { addEntity(n,depth,parent); if(parent!==page.id) membership(parent,n.id); }
      for (const e of slice.edges) allEdges.set(edgeKey(e),e);
      for (const g of slice.groups) {
        const id=JSON.stringify(g.path ?? [...JSON.parse(key),g.value]);
        nodes.push({id,subjectGroup:depth === 1,label:g.label+' · '+g.count,kind:'group',depth,parentId:parent,count:g.count,expanded:expanded.has(id)});
        membership(parent,id);
        if(expanded.has(id)) branch(id,id,depth+1);
      }
    }
    addEntity(page,0); branch('[]',page.id,1);
    for(const part of extra) {
      if(!seen.has(part.parent)) continue;
      for(const n of part.nodes) addEntity(n,1,part.parent);
      for(const e of part.edges) allEdges.set(edgeKey(e),e);
    }
    for (const e of query.data?.pages[0]?.edges ?? []) allEdges.set(edgeKey(e),e);
    const visible = seen;
    for (const e of allEdges.values()) {
      if (visible.has(e.source) && visible.has(e.target)) {
        edges.push({ ...e, id: edgeKey(e), kind: 'relation' });
      }
    }
    return { nodes, edges, total: nodes.length, rootId: page.id };
  }, [result.pages,paths,page,expanded,extra,query.data?.pages]);

  function toggleGroup(node: ViewNode) {
    if (node.kind === 'group') setExpanded(current => {
      const next = new Set(current);
      if (next.has(node.id)) {
        const prefix = JSON.parse(node.id) as string[];
        for (const id of current) {
          const parts = JSON.parse(id) as string[];
          if (prefix.every((v,i)=>parts[i]===v)) next.delete(id);
        }
      } else next.add(node.id);
      return next;
    });
  }
  function pick(node: ViewNode) {
    select(current => current === node.id ? null : node.id);
  }
  const config = useQuery({
    queryKey: ['deepscope-graph-settings'], staleTime: Infinity,
    queryFn: async ({ signal }) => {
      const res = await fetch(new URL('app-config.json', document.baseURI), { signal });
      if (!res.ok) throw new Error('无法读取图谱设置');
      return await res.json() as GraphSettings;
    },
  }).data;
  const capacity = config?.maxTotalNodes === 0 ? Infinity : config?.maxTotalNodes ?? 100;
  const graph = useMemo(() => {
    const first = query.data?.pages[0];
    const nodes = (first?.nodes ?? []).slice(0, capacity - 1);
    const ids = new Set([page.id, ...nodes.map(n => n.id)]);
    const edges = (first?.edges ?? []).filter(e => ids.has(e.source) && ids.has(e.target));
    return entityGraph(page, [{ parent: page.id, nodes, edges }, ...result.pages.filter(p=>!!p).map(p=>({ parent:page.id,nodes:p!.nodes,edges:p!.edges })), ...extra],capacity);
  }, [page, query.data?.pages, result.pages, extra, capacity]);
  const grouped = useGroups && (!!result.pages[0] || !result.error);
  const groupingPending = grouped && !result.pages[0];
  const inlineView = grouped ? view : graph.view;
  useEffect(() => {
    if (!groupingPending && selected && !inlineView.nodes.some(n => n.id === selected)) select(page.id);
  }, [groupingPending, inlineView, selected, page.id]);
  const memberKey = selected && expanded.has(selected) ? selected : '[]';
  const members = result.pages[paths.indexOf(memberKey)];
  const more = members && members.nodes.length < (members.total ?? 0) && graph.records.size < capacity ?
    { label: '继续显示成员 '+members.nodes.length+' / '+members.total, load:()=>setLimits(prev=>({...prev,[memberKey]:(prev[memberKey] ?? 1)+1})) } : undefined;
  const selectedNode = selected ? inlineView.nodes.find(n => n.id === selected) : undefined;
  // Draw once the first batch of neighbours is in: drawing the root alone and then adding the rest
  // runs a second layout pass that made the graph jump after the body had already settled.
  const loaded = query.error !== null || (query.data !== undefined && !dims.isPending && (result.pages[0] || result.error));
  const count = query.data?.pages[0]?.total ?? related.length;
  const autoExpand = count < useRelatedExpansionThreshold();
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (autoExpand && hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage();
  }, [autoExpand, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
  const canvas = (suffix: string) => <ExplorerCanvas categoryColors={colors} frameBeforeEntry
    key={JSON.stringify([page.id, orderKey, suffix,generation])} contextId={page.id + ':' + orderKey + ':' + suffix} view={inlineView}
    selectedId={selected} onSelect={pick} onOpen={n => navigate(address(domain, n.id))} onToggle={toggleGroup} onClear={() => select(null)} />;
  const controls = <div className="graph-controls">
    {selectedNode?.kind === 'group' && <button onClick={() => toggleGroup(selectedNode)}>{selectedNode.expanded ? '收起分类' : '展开分类'}</button>}
    {selectedNode?.kind === 'entity' && selectedNode.id !== page.id && <Link domain={domain} to={address(domain, selectedNode.id)}>打开「{selectedNode.label}」</Link>}
    {grouped && more && <button onClick={more.load}>{more.label}</button>}<button onClick={reset}>重置图谱</button>
  </div>;
  return <div className="graph">
    <div className="knowledge-graph-heading">
      <h3>关联图谱{count > 0 ? `（${count}）` : ''}</h3>
      <button type="button" className="graph-expand-button" title="放大图谱" aria-label="放大图谱" disabled={!loaded} onClick={() => { modal.current?.showModal(); enlarge(true); }}><Network size={17} aria-hidden="true" /></button>
    </div>
    {query.error && <p role="alert">{query.error.message}</p>}
    {result.error && <p role="alert">{result.error}</p>}
    {dims.error && <p>维度分组不可用，邻居按实体平铺展示。</p>}
    <div className="graph-outer"><div className="knowledge-graph">{loaded && canvas('inline')}</div></div>
    {controls}
    <dialog ref={modal} aria-label="关联图谱" className="knowledge-graph-dialog" onClose={() => enlarge(false)}>
      {enlarged && <LocalGraphExplorer colors={colors} domain={domain} page={page} graph={graph} config={config} groupedView={view}
        key={generation} reset={reset} prefs={prefs} moreGroups={more}
        hierarchy={hierarchy} changeHierarchy={changeHierarchy} groupingPending={groupingPending} groupingError={result.error}
        selection={selected} select={select} grouped={grouped} setGrouped={setGrouped} setExtra={setExtra} toggleGroup={toggleGroup} close={() => modal.current?.close()} />}
    </dialog>
    {count > 0 && <section className="backlinks">
      <h3>关联页面（{count}）</h3>
      <RelatedList key={String(autoExpand)} tree={relatedTree} domain={domain} directions={directions} defaultOpen={autoExpand} />
      {query.hasNextPage && <button type="button" className="dir-load-more" disabled={query.isFetchingNextPage}
        onClick={() => query.fetchNextPage()}>加载更多（已加载 {related.length} / {count}）</button>}
    </section>}
  </div>;
}

// The outline floats at the top right of the scrolling document.
function PageToc({ entries, container }: { entries: TocEntry[]; container: React.RefObject<HTMLElement | null> }) {
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const toc = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => { if (!toc.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); toc.current?.querySelector('button')?.focus(); } };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, [open]);
  useEffect(() => {
    const el = container.current;
    if (!el || entries.length === 0) return;
    const onScroll = () => {
      const base = el.getBoundingClientRect().top;
      const threshold = el.scrollTop + 100;
      let current: string | null = null;
      for (const entry of entries) {
        const heading = el.querySelector(`[id="${CSS.escape(entry.id)}"]`) as HTMLElement | null;
        if (!heading) continue;
        if (heading.getBoundingClientRect().top - base + el.scrollTop <= threshold) current = entry.id;
        else break;
      }
      setActive(current);
    };
    onScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [entries, container]);
  if (entries.length === 0) return null;
  return (
    <div className="floating-toc" ref={toc}>
      <button type="button" className="floating-toc-button" title="页面目录" aria-label="页面目录" aria-expanded={open} onClick={() => setOpen(v => !v)}>
        <List size={17} aria-hidden="true" />
      </button>
      {open && <nav className="floating-toc-panel" aria-label="页面目录"><strong>页面目录</strong>
      <ul className="toc-content">
        {entries.map(entry => (
          <li key={entry.id} className={`depth-${entry.depth - 1}`}>
            <a href={`#${entry.id}`} className={active === entry.id ? 'in-view' : undefined} onClick={e => {
              e.preventDefault();
              setOpen(false);
              container.current?.querySelector(`[id="${CSS.escape(entry.id)}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }}>{entry.text}</a>
          </li>
        ))}
      </ul></nav>}
    </div>
  );
}

// Frontmatter property list under the page title (Quartz note-properties panel).
// Wiki links inside values reuse the page link resolver; tags open the search overlay as `#tag`.
// With a configured properties chain only those fields are shown, in chain order.
function NoteProperties({ frontmatter, displayFields, domain, link, onSearchTag }: {
  frontmatter: Record<string, unknown> | undefined;
  displayFields?: string[];
  domain: string;
  link: (href: string) => string;
  onSearchTag: (tag: string) => void;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const fields = frontmatter ?? {};
  const rows = (displayFields
    ? displayFields.filter(field => field in fields).map(field => [field, fields[field]] as [string, unknown])
    : Object.entries(fields)).filter(([field]) => field !== 'title');
  if (rows.length === 0) return null;

  const renderText = (text: string): ReactNode => {
    const parts: ReactNode[] = [];
    let last = 0;
    for (const match of text.matchAll(/\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]/g)) {
      if (match.index! > last) parts.push(text.slice(last, match.index));
      parts.push(<Link key={match.index} domain={domain} to={link(match[1].trim())}>{(match[2] ?? match[1]).trim()}</Link>);
      last = match.index! + match[0].length;
    }
    parts.push(text.slice(last));
    return parts;
  };

  const renderValue = (key: string, value: unknown): ReactNode => {
    if (value == null) return <span className="note-properties-empty">—</span>;
    if (typeof value === 'boolean') return <input type="checkbox" checked={value} readOnly />;
    if (typeof value === 'number') return <code className="note-properties-number">{value}</code>;
    if (Array.isArray(value)) {
      if (key === 'tags') return <span className="note-properties-tags">{value.filter(t => typeof t === 'string').map((tag, i) => (
        <button type="button" key={i} className="prop-tag" onClick={() => onSearchTag(String(tag))}>{String(tag)}</button>
      ))}</span>;
      return value.map((item, i) => (
        <Fragment key={i}>{i > 0 && <span className="note-properties-separator">, </span>}{typeof item === 'string' ? renderText(item) : String(item)}</Fragment>
      ));
    }
    if (typeof value === 'object') return <code>{JSON.stringify(value)}</code>;
    return renderText(String(value));
  };

  return (
    <details
      className="note-properties"
      ref={panel}
      open={localStorage.getItem('note-properties-collapsed') !== 'true'}
      onToggle={() => localStorage.setItem('note-properties-collapsed', String(!panel.current?.open))}
    >
      <summary className="note-properties-header">
        <span>属性</span>
        <span className="note-properties-count">{rows.length}</span>
      </summary>
      <table className="note-properties-table">
        <tbody>
          {rows.map(([key, value]) => (
            <tr key={key} className="note-properties-row">
              <td className="note-properties-key">{key}</td>
              <td className="note-properties-value">{renderValue(key, value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function Reader({ domain, domainName, header, onOpenSearch, globalOpen, onCloseGlobal }: { domain: string; domainName: string; header: ReactNode; globalOpen: boolean; onCloseGlobal: () => void; onOpenSearch: (query?: string) => void }) {
  const location = useLocation();
  // 维度值页：?dimension=字段&value=值&scope=目录，主栏渲染维度视图，左侧目录树保留
  const dimensionView = !!(location.dimension && location.value);
  const folder = !dimensionView && !location.page;
  const dimensionScope = (location.scope || '').replace(/^\/+|\/+$/g, '');
  const id = dimensionView
    ? (dimensionScope ? '/' + dimensionScope : '/')
    : (folder ? location.folder : location.page) || '/';
  // Show the previous page until the next one arrives instead of flashing a loading state.
  const body = useQuery({ ...pageQuery(domain, folder, id), placeholderData: keepPreviousData, enabled: !dimensionView });
  const page = body.data;
  const loading = !dimensionView && body.isPlaceholderData;
  const activeFolder = dimensionView || folder ? id : (page?.folder_id ?? null);
  const main = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (dimensionView || (page && !loading) || body.error) restoreScroll(location.key, main.current);
  }, [location.key, dimensionView, page, loading, body.error]);
  const attachmentPrefix = useQuery({
    queryKey: ['knowledge-attachments'],
    staleTime: Infinity,
    retry: false,
    queryFn: ({ signal }) => read<{ url_path: string | null }>('/api/knowledge/attachments', signal),
  }).data?.url_path;
  const link = useCallback((href: string) => {
    const file = attachmentUrl(href, attachmentPrefix);
    if (file) return file;
    if (/^(?:[a-z][a-z\d+.-]*:|\/\/|#)/i.test(href)) return href;
    const url = new URL(href, 'https://knowledge.local' + (activeFolder || '/').replace(/\/$/, '') + '/');
    const path = decodeURIComponent(url.pathname);
    const name = path.split('/').pop()?.replace(/\.(md|html)$/i, '') || '';
    const pageId = resolvePageId(name);
    if (pageId) return address(domain, pageId) + url.hash;
    const folderPath = path.replace(/\/index(?:\.md|\.html)?$|\/$/i, '') || '/';
    if (isFolderPath(folderPath)) return address(domain, folderPath, true);
    return address(domain, name);
  }, [domain, activeFolder, attachmentPrefix]);
  const prepared = useMemo(() => {
    if (!page) return { source: '', entries: [] as TocEntry[], ids: new Map<string, string>() };
    const fallback = folder ? '该目录暂无说明。' : page.type === 'virtual' ? '此链接指向的页面尚未生成。' : '';
    const source = page.body_md ? stripTitle(page.body_md, page.title) : fallback;
    const { entries, ids } = buildToc(source);
    return { source, entries, ids };
  }, [page, folder]);
  const isEntity = !!page && page.type !== 'folder' && page.type !== 'tag';
  const hasRight = !dimensionView && !folder;
  return <>
    <header>{header}<AggregationPanel domain={domain} folder={activeFolder ?? '/'} /></header>
    {globalOpen && !(folder && id === '/') && <FolderScopeGraph domain={domain} folderId="/" global expandedOnly onDismiss={onCloseGlobal} />}
    <div className="knowledge-layout" data-has-right={hasRight}>
    <aside className="sidebar left" aria-label="知识目录">
      <SearchButton onOpen={onOpenSearch} />
      <DirectoryTree domain={domain} activeFolder={activeFolder} activePage={folder ? null : id} isFolderPage={folder} activePath={location.path} />
    </aside>
    <main ref={main} aria-busy={loading}>
      {!dimensionView && <PageToc key={id} entries={prepared.entries} container={main} />}
      {dimensionView ? (
        <DimensionValue domain={domain} field={location.dimension!} value={location.value!} scope={dimensionScope} path={location.path} matchFirstAny={location.matchFirstAny} />
      ) : body.error ? <p role="alert">{body.error.message}</p> : !page ? <p>正在读取知识页…</p> : <>
        <h1 className="page-title">{folder && id === '/' ? domainName : page.title}</h1>
        <NoteProperties frontmatter={page.frontmatter} displayFields={page.display_fields ?? undefined} domain={domain} link={link} onSearchTag={tag => onOpenSearch('#' + tag)} />
        <article>
          <Article source={prepared.source} domain={domain} link={link} ids={prepared.ids} attachmentPrefix={attachmentPrefix} />
        </article>
        {folder && <><FolderScopeGraph domain={domain} folderId={id} global={id === '/'} externalOpen={id === '/' && globalOpen} onDismiss={onCloseGlobal} /><FolderListing domain={domain} folderId={id} /></>}
      </>}
    </main>
    {hasRight && (
      <aside className="sidebar right">
        {!folder && isEntity && page && <Related key={page.id} domain={domain} page={page} />}
      </aside>
    )}
  </div></>;
}

export function SnapshotReader() {
  const location = useLocation();
  const [globalLocation, setGlobalLocation] = useState<string | null>(null);
  const [reading, setReading] = useState(() => localStorage.getItem('knowledge-reading-mode') === 'true');
  const [dark, setDark] = useState(() => localStorage.getItem('knowledge-dark-mode') === 'true');
  useEffect(() => { localStorage.setItem('knowledge-reading-mode', String(reading)); }, [reading]);
  useEffect(() => { localStorage.setItem('knowledge-dark-mode', String(dark)); }, [dark]);
  useEffect(() => { setGlobalLocation(null); }, [location.key]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const domains = useQuery({ queryKey: ['snapshot-domains'], staleTime: fresh, queryFn: ({ signal }) => read<{ id: string; name: string }[]>(base + '?include_names=true', signal) });
  const selected = domains.data?.find(entry => entry.id === location.knowledge);
  const domain = selected?.id;
  const domainName = selected?.name;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchQuery('');
        setSearchOpen(open => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const openSearch = (query?: string) => {
    // Runtime guard: a stray event object (e.g. passed through onClick) must not become the query.
    setSearchQuery(typeof query === 'string' ? query : '');
    setSearchOpen(true);
  };
  const header = <>
      <nav className="knowledge-history" aria-label="知识库浏览历史">
        <button type="button" aria-label="返回" title="返回" disabled={!location.canGoBack} onClick={() => stepHistory(-1)}><ArrowLeft size={17} aria-hidden="true" /></button>
        <button type="button" aria-label="前进" title="前进" disabled={!location.canGoForward} onClick={() => stepHistory(1)}><ArrowRight size={17} aria-hidden="true" /></button>
      </nav>
      {domain ? <>
        <Link domain={domain} to="?knowledge=" className="knowledge-catalog-link">全部业务域</Link>
        <Link className="domain-home-link" domain={domain} to={address(domain, '/', true)}><strong>{domainName}</strong></Link>
        <select aria-label="业务域" value={domain} onChange={e => navigate(address(e.target.value, '/', true))}>{domains.data?.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
      </> : <strong>DeepScope 知识库</strong>}
      <div className="knowledge-view-tools">
        <button type="button" disabled={!domain || !!domains.error} aria-label="查看全局图谱" title="查看全局图谱" aria-haspopup="dialog" onClick={() => setGlobalLocation(location.key)}><Globe size={19} /></button>
        <button type="button" aria-label="阅读模式" title={reading ? '退出阅读模式' : '阅读模式'} aria-pressed={reading} onClick={() => setReading(value => !value)}><BookOpen size={19} /></button>
        <button type="button" aria-label="夜间模式" title={dark ? '切换到日间模式' : '切换到夜间模式'} aria-pressed={dark} onClick={() => setDark(value => !value)}>{dark ? <Sun size={19} /> : <Moon size={19} />}</button>
      </div>
  </>;
  return <GraphDarkMode.Provider value={dark}><div className={dark ? "knowledge-reader dark" : "knowledge-reader"} data-reading={reading}>
    {domain && !domains.error ? <AggregationPreferences key={domain} domain={domain}><Reader domain={domain} domainName={domainName || domain} header={header} onOpenSearch={openSearch} globalOpen={globalLocation === location.key} onCloseGlobal={() => setGlobalLocation(null)} /></AggregationPreferences> :
      <><header>{header}</header>
        <main className="knowledge-catalog">
          <h1>业务域</h1>
          {domains.isPending ? <p role="status">正在读取业务域…</p> : domains.isError ? <>
            <p role="alert">{domains.error.message}</p>
            <button type="button" onClick={() => void domains.refetch()}>重新加载</button>
          </> : <>
            {location.knowledge && <p role="status">业务域「{location.knowledge}」不存在或尚未发布。</p>}
            {domains.data.length ? <ul>
              {domains.data.map(entry => <li key={entry.id}>
                <Link domain={entry.id} to={address(entry.id, '/', true)}>
                  <span>{entry.name}</span>
                  {entry.name !== entry.id && <small>{entry.id}</small>}
                </Link>
              </li>)}
            </ul> : <>
              <p>暂无已发布的知识库。</p>
              <p>构建或发布业务域快照后，刷新此页即可查看。</p>
              <button type="button" onClick={() => void domains.refetch()}>刷新列表</button>
            </>}
          </>}
        </main>
      </>}
    {searchOpen && domain && <SearchOverlay domain={domain} initialQuery={searchQuery} onClose={() => setSearchOpen(false)} />}
  </div></GraphDarkMode.Provider>;
}
