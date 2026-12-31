import { wikiLabel } from '@/lib/wiki-label';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { Network, X } from 'lucide-react';
import { GraphMembers } from './graph-members';
import { KnowledgeGraphDetail, KnowledgeGraphLegend } from './knowledge-graph-detail';
import { pageNode, subjectTitle } from './graph-data';
import { GraphWorkspace } from '../graph/graph-workspace';
import { ExplorerCanvas } from '../graph/explorer-canvas';
import { RelatedNodeList } from '../graph/associated-node--list';
import { useAggregationOrders, useSubjectCatalog } from './aggregation-preferences';
import { useGraphPreferences } from './graph-preferences';
import { ClassificationContents } from './folder-listing';
import type { Projection, ViewNode } from '@/types/graph-view';
import { getRelatedNodes } from '@/lib/related-nodes';
import { selectionStates } from '@/lib/graph-presentation';
import { entityColor, folderLabel, graphColorKeys } from '@/lib/graph-color';
import { formatNodeLabel } from '@/lib/graph-label';
import { appendScopeBatches, scopeRelationId, takeScopeBatch, type ScopeBatch } from '@/lib/scope-graph';
import { address, base, classificationAddress, dimensionAddress, dimensionValueQuery, neighborsQuery, pageQuery, Link, navigate, read, subjectKey, useDimensionValueLabel, useFolderTitle, type DimensionPath, type NeighborPage, type ScopeGraphResponse } from './util';

function combineBranches(results: UseQueryResult<ScopeGraphResponse>[]) {
  return { data: results.map(r => r.data), loading: results.some(r => r.isFetching),
    pending: results.some(r => r.isPending), error: results.find(r => r.error)?.error?.message };
}

const NODE_LIMIT = 100;
const EMPTY_NEIGHBOR_PAGES: NeighborPage[] = [];

function availableNeighbors(source: string, pages: NeighborPage[], subjectTitles: ReadonlyMap<string, string>): ScopeBatch {
  return {
    source,
    nodes: pages.flatMap(page => page.nodes.map(node => pageNode(node, 0, undefined, subjectTitles))),
    edges: pages.flatMap(page => page.edges.filter(edge => edge.type !== 'tag').map(({ source, target }) => ({
      source, target, id: scopeRelationId(source, target), kind: 'relation',
    }))),
  };
}

function ScopeGraph({ data, domain, contextId, path, matchFirstAny, title, expandedOnly, externalOpen, onDismiss, sourceNode = '' }: {
  title: string; expandedOnly?: boolean; externalOpen?: boolean; onDismiss?: () => void;
  data: ScopeGraphResponse; domain: string; contextId: string; path: DimensionPath; matchFirstAny: boolean;
  sourceNode?: string;
}) {
  const { colors, titles: subjectTitles } = useSubjectCatalog(domain);
  const [selected, select] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [filter, setFilter] = useState<string[]>([]);
  const [batches, setBatches] = useState<ScopeBatch[]>([]);
  const exploration = useRef<symbol | null>(null);
  const [exploring, setExploring] = useState(false);
  const [exploreError, setExploreError] = useState('');
  useEffect(() => () => { exploration.current = null; }, []);

  const dialog = useRef<HTMLDialogElement>(null);
  const [large, setLarge] = useState(!!expandedOnly);
  useEffect(() => { if (externalOpen) setLarge(true); }, [externalOpen]);
  useEffect(() => { if (large) dialog.current?.showModal(); }, [large]);
  const orders = useAggregationOrders();
  const preferences = useGraphPreferences();
  const batchSize = preferences.data?.batch ?? 5;
  type Branch = { folder: string; path: DimensionPath; parentId?: string };
  const [expanded, setExpanded] = useState<Record<string, Branch & { limit: number }>>({});
  const children = useQueries({ queries: Object.values(expanded).map(branch => {
    if (!branch.path.length) {
      const params = new URLSearchParams({ folder: branch.folder, graph_orders: JSON.stringify(orders), root_files_only: String(branch.folder === '/') });
      return { queryKey: ['subject-graph', domain, branch.folder, orders], queryFn: ({ signal }: { signal: AbortSignal }) =>
        read<ScopeGraphResponse>(base + '/' + encodeURIComponent(domain) + '/folder-graph?' + params, signal) };
    }
    const [field, value] = branch.path[branch.path.length - 1];
    return dimensionValueQuery(domain, field, value, branch.folder, branch.path, matchFirstAny, orders, sourceNode);
  }), combine: combineBranches });
  const { view, branches, branchData, shown } = useMemo(() => {
    const nodes = new Map<string, ViewNode>();
    const edges = new Map<string, Projection['edges'][number]>();
    const branches = new Map<string, Branch>();
    const branchData = new Map(Object.keys(expanded).map((id, i) => [id, children.data[i]]));
    const shown = new Map<string, number>();
    const add = (graph: ScopeGraphResponse, prefix: DimensionPath, parentId?: string, depth = 1) => {
      const ids = new Map<string, string>();
      const members = parentId === undefined ? graph.subgraph.nodes : graph.subgraph.nodes.slice(0, expanded[parentId].limit);
      for (const n of members) {
        const group = n.classification;
        const trail: DimensionPath = group && !group.subject ? [...prefix, [group.field, group.value]] : prefix;
        const id = group ? 'group:' + JSON.stringify([group.folder, trail]) : n.id;
        if (nodes.size >= NODE_LIMIT && !nodes.has(id)) continue;
        ids.set(n.id, id);
        if (group) branches.set(id, { folder: group.folder, path: trail, parentId });
        const subject = group ? subjectTitles.get(group.folder) ?? n.title : undefined;
        const labelInfo = group
          ? group.subject
            ? { role: 'subject-group' as const, subject: subject!, value: subject! }
            : { role: 'dimension-group' as const, subject, dimension: group.field, dimensionLabel: group.field, value: n.title }
          : { role: 'entity' as const, subject: subjectTitle(n, subjectTitles), value: n.title };
        nodes.set(id, { id, subjectGroup: group?.subject, label: labelInfo.value, labelInfo, dimensionHint: n.dimension_hint,
          kind: group ? 'group' : 'entity', count: group?.count, parentId, depth, expanded: !!expanded[id],
          entity: group ? undefined : { id, label: n.title, type: subjectKey(n), folderPath: n.folder_id, folderLabel: folderLabel(n.folder_id, subjectTitles), typeLabel: subjectTitle(n, subjectTitles), properties: {} } });
        if (parentId) {
          const key = JSON.stringify(['member', parentId, id]);
          edges.set(key, { id: key, source: parentId, target: id, kind: 'membership' });
        }
      }
      if (parentId !== undefined) shown.set(parentId, ids.size);
      for (const e of graph.subgraph.edges) {
        const source = ids.get(e.source), target = ids.get(e.target);
        if (!source || !target) continue;
        const id = scopeRelationId(source, target);
        edges.set(id, { id, source, target, kind: 'relation', label: e.count ? e.count + ' 条引用' : undefined });
      }
      for (const id of ids.values()) {
        const child = branchData.get(id), branch = branches.get(id);
        if (child && branch && !shown.has(id)) add(child, branch.path, id, depth + 1);
      }
    };
    add(data, path);
    const subjects = new Map([...branches].filter(([id]) => nodes.get(id)?.subjectGroup).map(([id, branch]) => [branch.folder, id]));
    const baseView = { nodes: [...nodes.values()], edges: [...edges.values()], total: data.count, rootId: '' };
    return { view: appendScopeBatches(baseView, batches, subjects, NODE_LIMIT), branches, branchData, shown };
  }, [data, path, expanded, children.data, batches, subjectTitles]);
  const selectedNode = view.nodes.find(n => n.id === selected);
  const selectedEntity = selectedNode?.kind === 'entity' ? selectedNode : undefined;
  const neighborOptions = neighborsQuery(domain, selectedEntity?.id ?? '');
  const neighbors = useInfiniteQuery({ ...neighborOptions, enabled: large && !!selectedEntity && !sourceNode });
  const pages = neighbors.data?.pages ?? EMPTY_NEIGHBOR_PAGES;
  const nextNeighbors = useMemo(() => selectedEntity && takeScopeBatch(view, availableNeighbors(selectedEntity.id, pages, subjectTitles), batchSize, NODE_LIMIT),
    [batchSize, pages, selectedEntity, subjectTitles, view]);
  const remainingSlots = NODE_LIMIT - view.nodes.length;
  const atLimit = remainingSlots === 0;
  const nextBatchSize = Math.min(batchSize, remainingSlots);
  const busy = exploring || children.pending;
  const expansionDisabled = atLimit || busy;
  function stopExploring() {
    exploration.current = null;
    setExploring(false);
    setExploreError('');
  }
  function choose(id: string | null) {
    if (id !== selected) stopExploring();
    select(id);
    setHover(null);
    if (!id) setFilter([]);
  }
  function reset() {
    stopExploring();
    setExpanded({});
    setBatches([]);
    setFilter([]);
    choose(null);
  }
  async function explore() {
    if (!selectedEntity || exploration.current || busy) return;
    const operation = Symbol();
    exploration.current = operation;
    setExploring(true);
    setExploreError('');
    try {
      let batch = nextNeighbors;
      let more = neighbors.hasNextPage;
      while ((batch?.nodes.length ?? 0) < nextBatchSize && more) {
        const result = await neighbors.fetchNextPage({ throwOnError: true, cancelRefetch: false });
        if (exploration.current !== operation) return;
        batch = takeScopeBatch(view, availableNeighbors(selectedEntity.id, result.data?.pages ?? [], subjectTitles), batchSize, NODE_LIMIT);
        more = result.hasNextPage;
      }
      if (batch?.nodes.length) {
        const addition = batch;
        setBatches(old => [...old, addition]);
      }
    } catch (error) {
      if (exploration.current === operation) setExploreError((error as Error).message);
    } finally {
      if (exploration.current === operation) {
        exploration.current = null;
        setExploring(false);
      }
    }
  }
  function toggle(node: ViewNode) {
    const branch = branches.get(node.id);
    if (!branch) return;
    choose(node.id);
    setExpanded(old => {
      if (!old[node.id]) {
        if (expansionDisabled) return old;
        return { ...old, [node.id]: { ...branch, limit: nextBatchSize } };
      }
      const next = { ...old };
      const collapsed = new Set([node.id]);
      for (const [id, child] of Object.entries(old)) {
        // Parents are expanded before their descendants.
        if (id === node.id || (child.parentId && collapsed.has(child.parentId))) {
          collapsed.add(id);
          delete next[id];
        }
      }
      return next;
    });
  }
  function nodeAddress(node: ViewNode) {
    const branch = branches.get(node.id);
    if (branch && !branch.path.length) return address(domain, branch.folder, true);
    return branch ? classificationAddress(domain, branch.folder, branch.path, matchFirstAny, sourceNode, !branch.path.length) : address(domain, node.id);
  }
  const graphData = useMemo(() => ({ nodes: view.nodes.map(node => ({ ...node,
    category: node.entity?.typeLabel, style: { fill: entityColor(node.entity, colors) },
  })), edges: view.edges }), [view, colors]);
  const traversal = useMemo(() => ({ nodes: graphData.nodes, edges: graphData.edges.filter(edge => selectedNode?.kind === 'group'
    ? edge.kind === 'membership' && edge.source === selectedNode.id : edge.kind === 'relation') }), [graphData, selectedNode]);
  const range = useMemo(() => selectedNode && getRelatedNodes(traversal, selectedNode.id,
    selectedNode.kind === 'group' ? Infinity : preferences.data?.neighbors ?? 99,
    selectedNode.kind === 'group' ? 1 : preferences.data?.depth ?? 2), [selectedNode, traversal, preferences.data]);
  const { subjects: categories, legend } = useMemo(() => graphColorKeys(view.nodes, colors), [view, colors]);
  const elementStates = useMemo(() => selectionStates(graphData, selectedNode?.id ?? null, hover,
    range ? range.visibleData : null, range ? range.treeEdgeIds : undefined, selectedEntity ? filter : []), [graphData, selectedNode, hover, range, selectedEntity, filter]);
  const canvas = <ExplorerCanvas
            categoryColors={colors} frameBeforeEntry wheelZoom={large} controls nodeLabelFontSize={14}
            key={contextId}
            contextId={contextId}
            view={view}
            selectedId={selectedNode?.id ?? null}
            elementStates={elementStates}
            onHover={setHover}
            onSelect={node => choose(selected === node.id ? null : node.id)}
            onToggle={toggle}
            onOpen={node => { dialog.current?.close(); navigate(nodeAddress(node)); }}
            onClear={() => choose(null)}
          />;
  const branch = selectedNode && branches.get(selectedNode.id);
  const selectedSubgraph = selectedNode && branchData.get(selectedNode.id)?.subgraph;
  const visibleMembers = selectedNode ? shown.get(selectedNode.id) ?? 0 : 0;
  const more = selectedNode && selectedSubgraph && visibleMembers < selectedSubgraph.nodes.length &&
    <button disabled={expansionDisabled} title={`已展开 ${visibleMembers} / ${selectedSubgraph.nodes.length} 个分类或实体`} onClick={() => setExpanded(old => {
      const entry = old[selectedNode.id];
      return entry ? { ...old, [selectedNode.id]: { ...entry, limit: entry.limit + nextBatchSize } } : old;
    })}>加载更多</button>;
  const errorMessage = children.error || exploreError;
  const graphMessage = atLimit ? `画布已达 ${NODE_LIMIT} 个节点，可收起分类腾出空间。`
    : children.loading ? '正在加载分类…' : exploring ? '正在探索关联节点…'
    : data.subgraph.truncated ? `初始画布展示前 ${data.subgraph.nodes.length} 个节点。` : '';
  const counts = `${view.nodes.length} 个节点，${view.edges.length} 条连线`;
  const detail = useQuery({ ...pageQuery(domain, false, selectedEntity?.id ?? ''), enabled: large && !!selectedEntity });
  const directPeers = new Set(traversal.edges.flatMap(edge => edge.source === selected ? [edge.target] : edge.target === selected ? [edge.source] : []));
  const toggleButton = selectedNode && branch && <button disabled={!selectedNode.expanded && expansionDisabled}
    onClick={() => toggle(selectedNode)}>{selectedNode.expanded ? '收起分类' : '展开分类'}</button>;
  const actions = selectedNode && <div className="local-graph-actions">
    {toggleButton}
    {branch?.path.length ? <button type="button" onClick={() => {
      dialog.current?.close();
      navigate(nodeAddress(selectedNode));
    }}>打开聚合页</button> : null}
    {more}
    {selectedEntity && !sourceNode && <>
      <button disabled={busy || neighbors.isFetching || !(nextNeighbors?.nodes.length || (!atLimit && neighbors.hasNextPage))}
        onClick={() => void explore()}>{exploring ? '正在探索…' : '探索更多'}</button>
      {neighbors.isError && !neighbors.data && <button onClick={() => void neighbors.refetch()}>重试</button>}
    </>}
    {!branch?.path.length && <Link domain={domain} to={nodeAddress(selectedNode)}>打开详情</Link>}
    {selectedEntity && !sourceNode && <small>已载入 {directPeers.size} / {pages[0]?.total ?? '…'}</small>}
    {selectedSubgraph && <small>已展开 {visibleMembers} / {selectedSubgraph.nodes.length}</small>}
  </div>;
  return <>
    {!expandedOnly && data.count > 0 && <div className="graph-outer dim-subgraph">
      <div className="knowledge-graph">{!large && canvas}</div>
      <button className="scope-enlarge" title="放大图谱" aria-label="放大图谱" onClick={() => setLarge(true)}><Network size={17} /></button>
    </div>}
    <dialog ref={dialog} aria-label={title} className="knowledge-graph-dialog" onClose={() => { stopExploring(); setLarge(false); onDismiss?.(); }}>
      {large && <>
        <div className="local-graph-heading"><Network size={19} aria-hidden="true"/><h2>{title}</h2><button className="local-graph-close" aria-label="关闭图谱" onClick={() => dialog.current?.close()}><X size={18}/></button></div>
        <div className="local-graph-toolbar scope-graph-toolbar">
          <span role={errorMessage ? 'alert' : 'status'} title={errorMessage || graphMessage || undefined}>{counts}{(errorMessage || graphMessage) && `，${errorMessage || graphMessage}`}</span>
          <button onClick={reset}>重置图谱</button>
        </div>
        <GraphWorkspace canvas={canvas}
          legend={<KnowledgeGraphLegend categories={legend} grouped={branches.size > 0} />}
          detail={selectedNode ? <KnowledgeGraphDetail node={selectedNode} domain={domain} page={detail.data}
            color={entityColor(selectedNode.entity, colors)} directNeighborCount={pages[0]?.total ?? directPeers.size}
            actions={actions} close={() => dialog.current?.close()} error={detail.error} /> : <p>选择节点，查看属性和关联范围。</p>}
          related={selectedNode?.kind === 'group' ? <GraphMembers view={view} node={selectedNode} select={choose} hover={setHover} highlighted={hover} colors={colors} /> : selectedEntity &&
            <RelatedNodeList relatedNodes={range ? range.relatedNodes : []} selectedNodeId={selectedEntity.id} highlightedNodeId={hover}
              selectNode={choose} highlightNode={setHover} categoryFilter={filter} setCategoryFilter={setFilter}
              categoryOptions={[...categories.keys()]} categoryColorMap={categories} />} />
      </>}
    </dialog>
    {!expandedOnly && data.subgraph.nodes.some(node => node.classification) && <p className="dim-status">图谱覆盖 {data.subgraph.represented ?? data.subgraph.nodes.length} / {data.count} 个实体</p>}
    {!expandedOnly && !large && (errorMessage || graphMessage) && <p className="dim-selected-hint" role={errorMessage ? 'alert' : 'status'}>{errorMessage || graphMessage}</p>}
    {!expandedOnly && !large && selectedNode && (
      <p className="dim-selected-hint">
        已选中「{formatNodeLabel(selectedNode)}」 {toggleButton} {more} <Link domain={domain} to={nodeAddress(selectedNode)}>{selectedNode.kind === 'group' ? '打开子分类' : '打开页面'}</Link>
      </p>
    )}
  </>;
}

function GlobalGraphNotice({ message, error, onDismiss }: { message: string; error: boolean; onDismiss?: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { dialog.current?.showModal(); }, []);
  return <dialog ref={dialog} aria-label="全局图谱" className="knowledge-graph-dialog" onClose={onDismiss}>
    <div className="local-graph-heading">
      <Network size={19} aria-hidden="true" /><h2>全局图谱</h2>
      <button className="local-graph-close" aria-label="关闭图谱" onClick={() => dialog.current?.close()}><X size={18} /></button>
    </div>
    <div className="global-graph-content"><p role={error ? 'alert' : undefined}>{message}</p></div>
  </dialog>;
}

export function FolderScopeGraph({ domain, folderId, global = false, expandedOnly, externalOpen, onDismiss }: { expandedOnly?: boolean; externalOpen?: boolean; onDismiss?: () => void; domain: string; folderId: string; global?: boolean }) {
  const orders = useAggregationOrders();
  const folderTitle = useFolderTitle(domain, folderId);
  const params = new URLSearchParams({ folder: folderId, graph_orders: JSON.stringify(orders) });
  const query = useQuery({
    queryKey: [global ? 'global-graph' : 'folder-graph', domain, folderId, orders],
    queryFn: ({ signal }) => read<ScopeGraphResponse>(base + '/' + encodeURIComponent(domain) + (global ? '/global-graph' : '/folder-graph?' + params), signal),
  });
  if (query.error || query.data?.count === 0) {
    const message = query.error?.message ?? '当前业务域暂无图谱节点。';
    return <>
      {!expandedOnly && (query.error || global) && <p role={query.error ? 'alert' : undefined}>{message}</p>}
      {(expandedOnly || externalOpen) && <GlobalGraphNotice message={message} error={!!query.error} onDismiss={onDismiss} />}
    </>;
  }
  if (!query.data) return null;
  const graph = <ScopeGraph title={global ? '全局图谱' : folderTitle + '的范围图谱'}
    {...{ expandedOnly, externalOpen, onDismiss }} key={JSON.stringify([domain, folderId, orders])}
    data={query.data} domain={domain} contextId={JSON.stringify([domain, folderId, orders])} path={[]} matchFirstAny={false} />;
  if (expandedOnly) return graph;
  return <section aria-label="范围图谱" className="folder-scope-graph">
    <h2 className="folder-group-title">{global ? '全局图谱' : '范围图谱'}</h2>
    {graph}
  </section>;
}

/** 维度值页：计数 + scope 说明（含清除）+ 关系子图 + 按目录分组的实体列表。 */
function BreadcrumbValue({ domain, folder, value }: { domain: string; folder: string; value: string }) {
  return useDimensionValueLabel(domain, folder, value);
}

export function DimensionValue({ domain, field, value, scope, path, matchFirstAny, sourceNode, subtree }: {
  domain: string; field: string; value: string; scope: string; path: DimensionPath;
  matchFirstAny: boolean; sourceNode: string; subtree: boolean;
}) {
  const orders = useAggregationOrders();
  const folderId = scope ? '/' + scope : '/';
  const folderTitle = useFolderTitle(domain, folderId);
  const valueLabel = useDimensionValueLabel(domain, folderId, value);
  const label = field ? valueLabel : wikiLabel(folderTitle);
  const filters: DimensionPath = path.length || !field ? path : [[field, value]];
  const matchFirst = matchFirstAny || (!!field && !path.length);
  const clearSourceAddress = field
    ? dimensionAddress(domain, field, value, scope, path, matchFirstAny, '', subtree)
    : classificationAddress(domain, folderId, [], false, '', subtree);
  const query = useQuery(dimensionValueQuery(domain, field, value, scope, path, matchFirstAny, orders, sourceNode, subtree));
  const data = query.data;
  const graphKey = JSON.stringify([domain, scope, field, value, path, matchFirstAny, orders, sourceNode, subtree]);
  return (
    <div className="dim-value">
      {path.length > 0 && <nav className="breadcrumb" aria-label="分类路径">
        <Link domain={domain} to={address(domain, folderId, true)}>{wikiLabel(folderTitle)}</Link>
        {path.map(([key, entry], i) => <span key={i} className="breadcrumb-seg">
          <span aria-hidden="true">›</span>
          {i === path.length - 1 ? <span aria-current="page"><small>{key}</small> {label}</span> :
            <Link domain={domain} to={classificationAddress(domain, scope, path.slice(0, i + 1), matchFirstAny, sourceNode, subtree)}><small>{key}</small> <BreadcrumbValue domain={domain} folder={folderId} value={entry} /></Link>}
        </span>)}
      </nav>}
      <h1 className="page-title">
        {label}
        <span className="dim-field-badge">{field || '主体'}</span>
      </h1>
      {query.error ? <p role="alert">{(query.error as Error).message}</p> : !data ? (
        <p className="dim-status">正在统计维度值…</p>
      ) : (
        <>
          <div className="dim-filter-bar">
            <span>共 {data.count} 个实体</span>
            {scope && field && (
              <span className="dim-scope-chip">
                来自 {wikiLabel(folderTitle)}
                <button type="button" aria-label="清除范围" onClick={() => navigate(dimensionAddress(domain, field, value, undefined, [], false, sourceNode))}>×</button>
              </span>
            )}
            {sourceNode && <span className="dim-scope-chip">
              关联来源 <Link domain={domain} to={address(domain, sourceNode)}>{wikiLabel(data.source_node?.title ?? sourceNode)}</Link>
              <button type="button" onClick={() => navigate(clearSourceAddress)}>清除上下文</button>
            </span>}
          </div>

          <ScopeGraph title={label + '的范围图谱'} key={graphKey} data={data} domain={domain} contextId={graphKey}
            path={filters} matchFirstAny={matchFirst} sourceNode={sourceNode} />

          <div className="dim-group-list">
            {!data.count ? <p className="page-list-empty">当前范围内没有匹配的文档。</p> : path.length > 0 && !subtree ? (
              <ClassificationContents domain={domain} folderId={folderId} path={path} matchFirstAny={matchFirstAny} sourceNode={sourceNode} />
            ) : data.groups.map(group => (
              <section className="dim-group" key={group.folder}>
                <h3 className="dim-group-title">
                  {wikiLabel(group.title)}
                  <span className="dim-group-count">{group.pages.length}</span>
                </h3>
                <ClassificationContents domain={domain} folderId={group.folder} path={filters} matchFirstAny={matchFirst} sourceNode={sourceNode} />
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
