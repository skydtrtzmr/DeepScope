import { wikiLabel } from '@/lib/wiki-label';
import { config, type GraphSettings } from '@/lib/app-config';
import { useGraphPreferences } from './graph-preferences';
import { pageNode, edgeKey, entityGraph, type Batch } from './graph-data';
import { ArrowLeft, ArrowRight, BookOpen, ChevronDown, ChevronRight, Globe, FileText, Folder, Layers, List, Moon, Network, Sun, Tag } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { keepPreviousData, useInfiniteQuery, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ExplorerCanvas, GraphDarkMode } from '../graph/explorer-canvas';
import type { Projection, ViewNode } from '@/types/graph-view';
import {
  address, base, classificationAddress, domainBase, fresh, Link, navigate, neighborsQuery, pageQuery,
  read, restoreScroll, stepHistory, useKnowledgeLinks, useLocation, type Body, type DimensionPath, type NeighborNode, type NeighborPage,
} from './util';
import { AggregationPanel, AggregationPreferences, useAggregation, useAggregationOrders, useSubjectCatalog, useRelatedExpansionThreshold } from './aggregation-preferences';
import { LOCAL_GRAPH_NODE_LABEL_FONT_SIZE, LocalGraphExplorer } from './local-graph-explorer';
import { DirectoryTree } from './directory-tree';
import { DirectorySidebar } from './directory-sidebar';
import { RelatedSidebar } from './related-sidebar';
import { FolderListing } from './folder-listing';
import { relatedDirectory, type RelatedDirectory } from './related-page-tree';
import { DimensionValue, FolderScopeGraph } from './dimensions';
import { SearchButton, SearchOverlay } from './search';
import { Article, stripTitle, buildToc, type TocEntry } from './knowledge-article';
import { NoteProperties } from './note-properties';
import { formatNodeLabel } from '@/lib/graph-label';
import { routeGroupRelations } from '@/lib/graph-presentation';
import './snapshot-reader.css';

// Local graph, top of the right sidebar (Quartz graph widget).
// Neighbours are aggregated (not filtered): grouped into one node per value of the
type GroupPage = NeighborPage & { groups: {
  value: string; label: string; count: number; path?: (string | null)[];
  classification_path?: DimensionPath;
  kind?: 'subject-group' | 'dimension-group'; subject?: string; dimension?: string; dimensionLabel?: string;
}[] };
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
        <span className="dir-link" title={(group.field ? group.field + '：' : '') + wikiLabel(group.title)}>{group.field && group.field + '：'}{wikiLabel(group.title)}</span>
        <span className="dir-group-count" aria-label={group.count + ' 个条目'}>{group.count}</span>
      </summary>
      <RelatedList tree={group.children} domain={domain} directions={directions} defaultOpen={defaultOpen} depth={depth + 1} />
    </details></li>)}
    {tree.pages.map(page => {
      const direction = ['', '引用', '被引用', '双向'][directions.get(page.id) ?? 0];
      return <li key={page.id} className="dir-row related-page-row" style={{ paddingLeft: indent }}>
        <span className="dir-chevron-placeholder" />
        <FileText className="dir-icon" size={15} aria-hidden="true" />
        <Link className="dir-link" title={wikiLabel(page.title)} domain={domain} to={address(domain, page.id)}>{wikiLabel(page.title)}</Link>
        {direction && <span className="related-direction">{direction}</span>}
      </li>;
    })}
  </ul>;
}

// Related nodes are grouped from the current page's neighbors.
function Related({ domain, page, config }: { domain: string; page: Body; config?: GraphSettings }) {
  const [selected, select] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [useGroups, setGrouped] = useState(true);
  const [extra, setExtra] = useState<Batch[]>([]);
  const [pendingBatch, setPendingBatch] = useState<Batch | null>(null);
  const [batchError, setBatchError] = useState('');
  const [generation, resetGeneration] = useState(0);
  const [limits, setLimits] = useState<Record<string,number>>({});
  const [groupLimits, setGroupLimits] = useState<Record<string, number>>({});
  const prefs = useGraphPreferences().data;
  const batch = prefs?.batch ?? 5;
  function reset() {
    setPendingBatch(null);
    setBatchError('');
    setGroupLimits({});
    select(null); setExpanded(new Set()); setExtra([]); setLimits({}); setGrouped(true); resetGeneration(n=>n+1);
  }
  const modal = useRef<HTMLDialogElement>(null);
  const [enlarged, enlarge] = useState(false);
  const { colors, titles: subjectTitles } = useSubjectCatalog(domain);
  const query = useInfiniteQuery(neighborsQuery(domain, page.id));
  const { order, query: dims } = useAggregation(domain, page.folder_id ?? '/');
  const orders = useAggregationOrders();
  const groupOrderKey = JSON.stringify(orders);
  const orderKey = JSON.stringify(order);
  const related = useMemo(() => query.data?.pages.flatMap(p => p.nodes) ?? [], [query.data]);
  const relations = useMemo(() => query.data?.pages.flatMap(p => p.edges) ?? [], [query.data]);
  useEffect(()=>{ setExpanded(new Set()); setLimits({}); setGroupLimits({}); },[orderKey,groupOrderKey]);
  // Namespace every path by its real anchor. Two people can each have a 问答 group.
  const rootKey = JSON.stringify([page.id]);
  const explored = useMemo(() => {
    const peers = new Map<string, string[]>();
    for (const part of extra) {
      if (part.parent === page.id || !part.nodes.length) continue;
      const ids = peers.get(part.parent) ?? [];
      ids.push(...part.nodes.map(n => n.id));
      peers.set(part.parent, ids);
    }
    return peers;
  }, [page.id, extra]);
  const paths = useMemo(() => [rootKey, ...Array.from(explored.keys(), id => JSON.stringify([id])), ...expanded],
    [rootKey, explored, expanded]);
  const requests = useMemo(() => paths.flatMap(key => {
    const [anchor, ...path]: [string, ...(string | null)[]] = JSON.parse(key);
    return Array.from({length:limits[key] ?? 1}, (_,i) => ({key,anchor,path,offset:i*batch}));
  }), [paths,limits,batch]);
  function groupQuery({ key, anchor, path, offset }: typeof requests[number], memberIds?: string[]) {
    return {
      queryKey: ['local-groups', domain, page.id, groupOrderKey, key, offset, batch, dims.data?.min_group_size, memberIds],
      enabled: !dims.isPending,
      staleTime: 60000,
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const res = await fetch(base + '/' + encodeURIComponent(domain) + '/neighbor-groups', {
          method: 'POST', signal, headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: anchor, fields: order, orders, path, hierarchy: 'folder', member_ids: memberIds,
            limit: batch, offset, minimum: dims.data?.min_group_size ?? 1,
          }),
        });
        if (!res.ok) throw new Error('分类成员查询失败');
        return await res.json() as GroupPage;
      },
    };
  }
  const response = useQueries({
    queries: requests.map(request => groupQuery(request, explored.get(request.anchor))),
    combine: groupResults,
  });

  // Keep the current graph subscribed until every expanded page for the new batch is cached.
  function addBatch(part: Batch) {
    setBatchError('');
    if (useGroups && !response.error && part.parent !== page.id && part.nodes.length) {
      setPendingBatch(part);
    } else {
      setExtra(previous => [...previous, part]);
    }
  }
  function pendingQueries() {
    if (!pendingBatch) return [];
    const anchor = pendingBatch.parent;
    const memberIds = [...(explored.get(anchor) ?? []), ...pendingBatch.nodes.map(node => node.id)];
    const pages = requests.filter(request => request.anchor === anchor);
    if (!pages.length) pages.push({ key: JSON.stringify([anchor]), anchor, path: [], offset: 0 });
    return pages.map(request => groupQuery(request, memberIds));
  }
  const next = useQueries({ queries: pendingQueries(), combine: groupResults });
  useEffect(() => {
    if (!pendingBatch) return;
    if (next.error) setBatchError(next.error);
    else if (next.pages.some(part => !part)) return;
    else setExtra(previous => [...previous, pendingBatch]);
    setPendingBatch(null);
  }, [pendingBatch, next]);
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
  const { view, groupAddresses } = useMemo(() => {
    const nodes: ViewNode[] = [];
    const edges: Projection['edges'] = [];
    const groupAddresses = new Map<string, string>();
    const seen = new Set<string>();
    function addEntity(page: NeighborNode, depth: number, parentId?: string) {
      if (seen.has(page.id)) return;
      seen.add(page.id);
      nodes.push({ ...pageNode(page, depth, parentId, subjectTitles), dimensionHint: page.dimension_hint });
    }
    function membership(parent: string, child: string) {
      edges.push({ id: JSON.stringify(['membership', parent, child]), source: parent, target: child, kind: 'membership' });
    }
    const allEdges = new Map<string,NeighborPage['edges'][number]>();
    function branch(key:string, anchor:string, parent:string, depth:number) {
      const slice=result.pages[paths.indexOf(key)];
      if (!slice) return;
      for (const n of slice.nodes) { addEntity(n,depth,parent); if(parent!==anchor) membership(parent,n.id); }
      for (const e of slice.edges) allEdges.set(edgeKey(e),e);
      // Cap subcategories independently of entity pagination. Top-level folders stay visible.
      const groups = parent === anchor ? slice.groups : [...slice.groups]
        .sort((a, b) => b.count - a.count)
        .slice(0, groupLimits[key] ?? batch);
      for (const g of groups) {
        const id=JSON.stringify(g.path ? [anchor,...g.path] : [...JSON.parse(key),g.value]);
        const subjectGroup = g.kind === 'subject-group' || (!g.kind && depth === 1);
        if (subjectGroup || g.classification_path?.length) {
          groupAddresses.set(id, classificationAddress(domain, g.path?.[0] ?? g.value, g.classification_path ?? [], false, anchor, false));
        }
        const labelInfo = subjectGroup
          ? { role: 'subject-group' as const, subject: g.subject ?? g.label, value: g.subject ?? g.label }
          : { role: 'dimension-group' as const, subject: g.subject, dimension: g.dimension ?? '', dimensionLabel: g.dimensionLabel, value: g.value };
        nodes.push({id, subjectGroup, label: labelInfo.value, labelInfo, kind:'group',depth,parentId:parent,count:g.count,expanded:expanded.has(id)});
        membership(parent,id);
        if(expanded.has(id)) branch(id,anchor,id,depth+1);
      }
    }
    addEntity(page,0);
    branch(rootKey,page.id,page.id,1);
    const groupedFolders = new Set(result.pages[0]?.groups.map(g => g.value));
    for (const part of extra) {
      if (part.parent === page.id) {
        // The root query already counts every direct peer, including unloaded ones.
        for (const n of part.nodes) if (!groupedFolders.has(n.folder_id ?? '/')) addEntity(n,1,page.id);
      }
      for (const e of part.edges) allEdges.set(edgeKey(e),e);
    }
    for (const anchor of explored.keys()) {
      const parent = nodes.find(n => n.id === anchor);
      if (parent) branch(JSON.stringify([anchor]),anchor,anchor,parent.depth+1);
    }
    for (const e of query.data?.pages[0]?.edges ?? []) allEdges.set(edgeKey(e),e);
    const visible = seen;
    for (const e of allEdges.values()) {
      if (visible.has(e.source) && visible.has(e.target)) {
        edges.push({ ...e, id: edgeKey(e), kind: 'relation' });
      }
    }
    const anchors = new Map(nodes.map(node => [node.id, node]));
    const subjects = new Set<string>();
    const repeated = new Set<string>();
    for (const node of nodes) {
      if (!node.subjectGroup) continue;
      if (subjects.has(node.label)) repeated.add(node.label);
      subjects.add(node.label);
    }
    for (const node of nodes) {
      if (!node.subjectGroup || !node.parentId || !repeated.has(node.label)) continue;
      const anchor = anchors.get(node.parentId);
      if (anchor) node.dimensionHint = { field: '来源', value: anchor.label };
    }
    return { view: { nodes, ...routeGroupRelations(nodes, edges), total: nodes.length, rootId: page.id }, groupAddresses };
  }, [result.pages,paths,page,expanded,extra,query.data?.pages,subjectTitles,rootKey,explored,domain,groupLimits,batch]);

  function toggleGroup(node: ViewNode) {
    if (node.kind !== 'group') return;
    select(node.id);
    setExpanded(current => {
      const next = new Set(current);
      if (next.has(node.id)) {
        const prefix = JSON.parse(node.id) as (string | null)[];
        for (const id of current) {
          const parts = JSON.parse(id) as (string | null)[];
          if (prefix.every((v,i)=>parts[i]===v)) next.delete(id);
        }
      } else next.add(node.id);
      return next;
    });
  }
  function pick(node: ViewNode) {
    select(current => current === node.id ? null : node.id);
  }
  const capacity = config?.maxTotalNodes === 0 ? Infinity : config?.maxTotalNodes ?? 100;
  const graph = useMemo(() => {
    const first = query.data?.pages[0];
    const nodes = (first?.nodes ?? []).slice(0, capacity - 1);
    const ids = new Set([page.id, ...nodes.map(n => n.id)]);
    const edges = (first?.edges ?? []).filter(e => ids.has(e.source) && ids.has(e.target));
    return entityGraph(page, [{ parent: page.id, nodes, edges }, ...result.pages.flatMap((p,i)=>p && JSON.parse(paths[i])[0] === page.id ? [{ parent:page.id,nodes:p.nodes,edges:p.edges }] : []), ...extra],capacity,subjectTitles);
  }, [page, query.data?.pages, result.pages, paths, extra, capacity, subjectTitles]);
  const grouped = useGroups && (!!result.pages[0] || !result.error);
  const groupingPending = grouped && !result.pages[0];
  const inlineView = grouped ? view : graph.view;
  useEffect(() => {
    if (!groupingPending && selected && !inlineView.nodes.some(n => n.id === selected)) select(page.id);
  }, [groupingPending, inlineView, selected, page.id]);
  const memberKey = selected && expanded.has(selected) ? selected : selected && explored.has(selected) ? JSON.stringify([selected]) : rootKey;
  const members = result.pages[paths.indexOf(memberKey)];
  const groupLimit = groupLimits[memberKey] ?? batch;
  const moreMembers = members && members.nodes.length < (members.total ?? 0) && (JSON.parse(memberKey)[0] !== page.id || graph.records.size < capacity) ?
    { label: '继续显示成员 '+members.nodes.length+' / '+members.total, load:()=>setLimits(prev=>({...prev,[memberKey]:(prev[memberKey] ?? 1)+1})) } : undefined;
  const more = expanded.has(memberKey) && members && members.groups.length > groupLimit ? {
    label: `更多子分类（已显示 ${groupLimit} / ${members.groups.length}）`,
    load: () => setGroupLimits(previous => ({ ...previous, [memberKey]: groupLimit + batch })),
  } : moreMembers;
  const selectedNode = selected ? inlineView.nodes.find(n => n.id === selected) : undefined;
  const groupAddress = selectedNode && groupAddresses.get(selectedNode.id);
  // Draw once the first batch of neighbours is in: drawing the root alone and then adding the rest
  // runs a second layout pass that made the graph jump after the body had already settled.
  const loaded = query.error !== null || (query.data !== undefined && !dims.isPending && (result.pages[0] || result.error));
  const count = query.data?.pages[0]?.total ?? related.length;
  const autoExpand = count < useRelatedExpansionThreshold();
  const { hasNextPage, isFetching, isFetchNextPageError, fetchNextPage } = query;
  useEffect(() => {
    if (autoExpand && hasNextPage && !isFetching && !isFetchNextPageError) void fetchNextPage();
  }, [autoExpand, hasNextPage, isFetching, isFetchNextPageError, fetchNextPage]);
  const canvas = (suffix: string) => <ExplorerCanvas categoryColors={colors} frameBeforeEntry nodeLabelFontSize={LOCAL_GRAPH_NODE_LABEL_FONT_SIZE}
    key={JSON.stringify([page.id, orderKey, suffix,generation])} contextId={page.id + ':' + orderKey + ':' + suffix} view={inlineView}
    selectedId={selected} onSelect={pick} onOpen={n => navigate(address(domain, n.id))} onToggle={toggleGroup} onClear={() => select(null)} />;
  const controls = <div className="graph-controls">
    {selectedNode?.kind === 'group' && <button onClick={() => toggleGroup(selectedNode)}>{selectedNode.expanded ? '收起分类' : '展开分类'}</button>}
    {groupAddress && <button type="button" onClick={() => navigate(groupAddress)}>打开聚合页</button>}
    {selectedNode?.kind === 'entity' && selectedNode.id !== page.id && <Link domain={domain} to={address(domain, selectedNode.id)}>打开「{formatNodeLabel(selectedNode, false)}」</Link>}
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
        key={generation} reset={reset} prefs={prefs} moreGroups={more} groupAddress={groupAddress}
        groupingPending={groupingPending} groupingError={result.error} loadingBatch={!!pendingBatch} batchError={batchError}
        selection={selected} select={select} grouped={grouped} setGrouped={setGrouped} addBatch={addBatch} toggleGroup={toggleGroup} close={() => modal.current?.close()} />}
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

function Reader({ domain, domainName, header, onOpenSearch, globalOpen, onCloseGlobal, config }: { domain: string; domainName: string; header: ReactNode; globalOpen: boolean; onCloseGlobal: () => void; onOpenSearch: (query?: string) => void; config?: GraphSettings }) {
  const location = useLocation();
  // 维度值页：?dimension=字段&value=值&scope=目录，主栏渲染维度视图，左侧目录树保留
  const dimensionView = !!(location.dimension && location.value) || !!(location.scope && !location.dimension);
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
  const { link, attachmentPrefix } = useKnowledgeLinks(domain, activeFolder);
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
    <DirectorySidebar hasRight={hasRight}>
      <SearchButton onOpen={onOpenSearch} />
      <DirectoryTree domain={domain} activeFolder={activeFolder} activePage={folder ? null : id} isFolderPage={folder} activePath={location.path} />
    </DirectorySidebar>
    <main ref={main} aria-busy={loading}>
      {!dimensionView && <PageToc key={id} entries={prepared.entries} container={main} />}
      {dimensionView ? (
        <DimensionValue domain={domain} field={location.dimension ?? ''} value={location.value ?? ''} scope={dimensionScope} path={location.path}
          matchFirstAny={location.matchFirstAny} sourceNode={location.sourceNode} subtree={location.subtree} />
      ) : body.error ? <p role="alert">{body.error.message}</p> : !page ? <p>正在读取知识页…</p> : <>
        <h1 className="page-title">{folder && id === '/' ? domainName : wikiLabel(page.title)}</h1>
        <NoteProperties frontmatter={page.frontmatter} displayFields={page.display_fields ?? undefined} domain={domain} link={link} attachmentPrefix={attachmentPrefix} onSearchTag={tag => onOpenSearch('#' + tag)} />
        <article className="knowledge-article">
          <Article source={prepared.source} domain={domain} link={link} ids={prepared.ids} attachmentPrefix={attachmentPrefix} />
        </article>
        {folder && <><FolderScopeGraph domain={domain} folderId={id} global={id === '/'} externalOpen={id === '/' && globalOpen} onDismiss={onCloseGlobal} /><FolderListing domain={domain} folderId={id} /></>}
      </>}
    </main>
    {hasRight && (
      <RelatedSidebar>
        {!folder && isEntity && page && <Related key={JSON.stringify([domain, page.id])} domain={domain} page={page} config={config} />}
      </RelatedSidebar>
    )}
  </div></>;
}

type Domain = { id: string; name: string };

function DomainSwitcher({ current, domains }: { current: Domain; domains: Domain[] }) {
  const dropdown = useRef<HTMLDetailsElement>(null);
  const alternatives = domains.filter(domain => domain.id !== current.id);
  useEffect(() => {
    const closeOutside = (event: PointerEvent) => {
      const panel = dropdown.current;
      if (panel?.open && event.target instanceof Node && !panel.contains(event.target)) panel.open = false;
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);
  return <div className="knowledge-domain-switcher">
    <Link className="domain-home-link" domain={current.id} to={address(current.id, '/', true)} title={current.name}><strong>{current.name}</strong></Link>
    {alternatives.length > 0 && <details ref={dropdown} onBlur={event => {
      if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
    }} onKeyDown={event => {
      if (event.key !== 'Escape' || !event.currentTarget.open) return;
      event.preventDefault();
      event.stopPropagation();
      event.currentTarget.querySelector('summary')?.focus();
      event.currentTarget.open = false;
    }}>
      <summary aria-label="切换业务域" title="切换业务域"><ChevronDown size={16} aria-hidden="true" /></summary>
      <ul aria-label="其他业务域" className="knowledge-domain-options">
        {alternatives.map(domain => <li key={domain.id}><Link domain={domain.id} to={address(domain.id, '/', true)}>{domain.name}</Link></li>)}
      </ul>
    </details>}
  </div>;
}

export function SnapshotReader() {
  const location = useLocation();
  const knowledgeTitle = (typeof config?.knowledgeTitle === 'string' && config.knowledgeTitle.trim()) || 'DeepScope 知识库';
  const [globalLocation, setGlobalLocation] = useState<string | null>(null);
  const [reading, setReading] = useState(() => localStorage.getItem('knowledge-reading-mode') === 'true');
  const [dark, setDark] = useState(() => localStorage.getItem('knowledge-dark-mode') === 'true');
  useEffect(() => { localStorage.setItem('knowledge-reading-mode', String(reading)); }, [reading]);
  useEffect(() => { localStorage.setItem('knowledge-dark-mode', String(dark)); }, [dark]);
  useEffect(() => { setGlobalLocation(null); }, [location.key]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const requestedDomain = location.knowledge;
  const isolated = !!requestedDomain && config.isolateKnowledgeDomain !== false;
  const domains = useQuery({
    queryKey: ['snapshot-domains'],
    staleTime: fresh,
    enabled: !isolated,
    queryFn: ({ signal }) => read<{ domain: string; title: string }[]>(base + '?include_names=true', signal)
      .then(rows => rows.map(({ domain, title }) => ({ id: domain, name: title }))),
  });
  const currentDomain = useQuery({
    queryKey: ['snapshot-domain', requestedDomain],
    staleTime: fresh,
    enabled: isolated,
    queryFn: async ({ signal }): Promise<Domain> => {
      const id = requestedDomain!;
      const { title } = await read<{ title: string }>(domainBase + encodeURIComponent(id) + '?published_only=true', signal);
      return { id, name: title || id };
    },
  });
  const domainQuery = isolated ? currentDomain : domains;
  const selected = isolated ? currentDomain.data : domains.data?.find(entry => entry.id === requestedDomain);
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
      {selected && isolated
        ? <Link className="domain-home-link" domain={selected.id} to={address(selected.id, '/', true)}><strong>{selected.name}</strong></Link>
        : selected ? <DomainSwitcher key={selected.id} current={selected} domains={domains.data ?? []} /> : <strong>{knowledgeTitle}</strong>}
      <div className="knowledge-view-tools">
        {domain && !isolated && <Link domain={domain} to="?knowledge=" className="knowledge-catalog-link">全部业务域</Link>}
        <button type="button" disabled={!domain || !!domainQuery.error} aria-label="查看全局图谱" title="查看全局图谱" aria-haspopup="dialog" onClick={() => setGlobalLocation(location.key)}><Globe size={19} /></button>
        <button type="button" aria-label="阅读模式" title={reading ? '退出阅读模式' : '阅读模式'} aria-pressed={reading} onClick={() => setReading(value => !value)}><BookOpen size={19} /></button>
        <button type="button" aria-label="夜间模式" title={dark ? '切换到日间模式' : '切换到夜间模式'} aria-pressed={dark} onClick={() => setDark(value => !value)}>{dark ? <Sun size={19} /> : <Moon size={19} />}</button>
      </div>
  </>;
  return <GraphDarkMode.Provider value={dark}><div className={dark ? "knowledge-reader dark" : "knowledge-reader"} data-reading={reading}>
    {domain && !domainQuery.error ? <AggregationPreferences key={domain} domain={domain}><Reader domain={domain} domainName={domainName || domain} header={header} onOpenSearch={openSearch} globalOpen={globalLocation === location.key} onCloseGlobal={() => setGlobalLocation(null)} config={config} /></AggregationPreferences> :
      <><header>{header}</header>
        <main className="knowledge-catalog">
          <h1>{isolated ? requestedDomain : '业务域'}</h1>
          {domainQuery.isPending ? <p role="status">正在读取业务域…</p> : domainQuery.isError ? <>
            <p role="alert">{domainQuery.error.message}</p>
            <button type="button" onClick={() => void domainQuery.refetch()}>重新加载</button>
          </> : <>
            {location.knowledge && <p role="status">业务域「{location.knowledge}」不存在或尚未发布。</p>}
            {domains.data?.length ? <ul>
              {domains.data.map(entry => <li key={entry.id}>
                <Link domain={entry.id} to={address(entry.id, '/', true)}>
                  <span>{entry.name}</span>
                  {entry.name !== entry.id && <small>{entry.id}</small>}
                </Link>
              </li>)}
            </ul> : <>
              <p>暂无已发布的知识库。</p>
              <p>构建或发布业务域快照后，刷新此页即可查看。</p>
              <button type="button" onClick={() => void domainQuery.refetch()}>刷新列表</button>
            </>}
          </>}
        </main>
      </>}
    {searchOpen && domain && <SearchOverlay domain={domain} initialQuery={searchQuery} onClose={() => setSearchOpen(false)} />}
  </div></GraphDarkMode.Provider>;
}
