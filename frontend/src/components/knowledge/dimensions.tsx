import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { Network, X } from 'lucide-react';
import { GraphMembers, nodeName } from './graph-members';
import { pageNode, subjectTitle } from './graph-data';
import { GraphWorkspace } from '../graph/graph-workspace';
import { ExplorerCanvas } from '../graph/explorer-canvas';
import { EntityDetail } from '../graph/entity-detail';
import { RelatedNodeList } from '../graph/associated-node--list';
import { useAggregationOrders, useSubjectColors } from './aggregation-preferences';
import { useGraphPreferences } from './graph-preferences';
import { ClassificationContents } from './folder-listing';
import type { Projection, ViewNode } from '@/types/graph-view';
import { getRelatedNodes } from '@/lib/related-nodes';
import { selectionStates } from '@/lib/graph-presentation';
import { getNodeColor } from '@/lib/graph-color';
import { appendScopeBatches, scopeRelationId, takeScopeBatch, type ScopeBatch } from '@/lib/scope-graph';
import { address, base, classificationAddress, dimensionAddress, dimensionValueQuery, neighborsQuery, pageQuery, Link, navigate, read, subjectKey, type DimensionPath, type NeighborPage, type ScopeGraphResponse } from './util';


/** scope 转展示名：取路径最后一段（“任务/年度” → “年度”）。 */
function scopeTitle(scope: string): string {
  return scope.split('/').filter(Boolean).pop() ?? scope;
}

function combineBranches(results: UseQueryResult<ScopeGraphResponse>[]) {
  return { data: results.map(r => r.data), loading: results.some(r => r.isFetching),
    pending: results.some(r => r.isPending), error: results.find(r => r.error)?.error?.message };
}

const NODE_LIMIT = 100;
const EMPTY_NEIGHBOR_PAGES: NeighborPage[] = [];

function availableNeighbors(source: string, pages: NeighborPage[]): ScopeBatch {
  return {
    source,
    nodes: pages.flatMap(page => page.nodes.map(node => pageNode(node, 0))),
    edges: pages.flatMap(page => page.edges.filter(edge => edge.type !== 'tag').map(({ source, target }) => ({
      source, target, id: scopeRelationId(source, target), kind: 'relation',
    }))),
  };
}

function ScopeGraph({ data, domain, contextId, path, matchFirstAny, title, global, expandedOnly, externalOpen, onDismiss }: {
  title: string; global?: boolean; expandedOnly?: boolean; externalOpen?: boolean; onDismiss?: () => void;
  data: ScopeGraphResponse; domain: string; contextId: string; path: DimensionPath; matchFirstAny: boolean;
}) {
  const colors = useSubjectColors(domain);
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
  const preferences = useGraphPreferences(domain);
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
    return dimensionValueQuery(domain, field, value, branch.folder, branch.path, matchFirstAny, orders);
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
        nodes.set(id, { id, subjectGroup: group?.subject, label: group ? (group.subject ? '' : group.field + '：') + n.title + '（' + group.count + '）' : n.title,
          kind: group ? 'group' : 'entity', count: group?.count, parentId, depth, expanded: !!expanded[id],
          entity: group ? undefined : { id, label: n.title, type: subjectKey(n), typeLabel: subjectTitle(n), properties: {} } });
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
  }, [data, path, expanded, children.data, batches]);
  const selectedNode = view.nodes.find(n => n.id === selected);
  const selectedEntity = selectedNode?.kind === 'entity' ? selectedNode : undefined;
  const neighborOptions = neighborsQuery(domain, selectedEntity?.id ?? '');
  const neighbors = useInfiniteQuery({ ...neighborOptions, enabled: !!global && large && !!selectedEntity });
  const pages = neighbors.data?.pages ?? EMPTY_NEIGHBOR_PAGES;
  const nextNeighbors = useMemo(() => selectedEntity && takeScopeBatch(view, availableNeighbors(selectedEntity.id, pages), batchSize, NODE_LIMIT),
    [batchSize, pages, selectedEntity, view]);
  const remainingSlots = NODE_LIMIT - view.nodes.length;
  const atLimit = remainingSlots === 0;
  const nextBatchSize = Math.min(batchSize, remainingSlots);
  const busy = exploring || preferences.isPending || children.pending;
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
        batch = takeScopeBatch(view, availableNeighbors(selectedEntity.id, result.data?.pages ?? []), batchSize, NODE_LIMIT);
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
    return branch ? classificationAddress(domain, branch.folder, branch.path, matchFirstAny) : address(domain, node.id);
  }
  const graphData = useMemo(() => ({ nodes: view.nodes.map(node => ({ ...node,
    category: node.entity?.typeLabel, style: { fill: colors.get(node.entity?.type ?? '') ?? getNodeColor(node.entity?.type) },
  })), edges: view.edges }), [view, colors]);
  const traversal = useMemo(() => ({ nodes: graphData.nodes, edges: graphData.edges.filter(edge => selectedNode?.kind === 'group'
    ? edge.kind === 'membership' && edge.source === selectedNode.id : edge.kind === 'relation') }), [graphData, selectedNode]);
  const range = useMemo(() => selectedNode && getRelatedNodes(traversal, selectedNode.id,
    selectedNode.kind === 'group' ? Infinity : preferences.data?.neighbors ?? 99,
    selectedNode.kind === 'group' ? 1 : preferences.data?.depth ?? 2), [selectedNode, traversal, preferences.data]);
  const categories = useMemo(() => new Map(graphData.nodes.flatMap(node => node.category ? [[node.category, node.style.fill]] : [])), [graphData]);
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
  const fields = (detail.data?.display_fields ?? Object.keys(detail.data?.frontmatter ?? {}))
    .filter(field => field !== 'title' && detail.data?.frontmatter?.[field] != null);
  const directPeers = new Set(traversal.edges.flatMap(edge => edge.source === selected ? [edge.target] : edge.target === selected ? [edge.source] : []));
  const toggleButton = selectedNode && branch && <button disabled={!selectedNode.expanded && expansionDisabled}
    onClick={() => toggle(selectedNode)}>{selectedNode.expanded ? '收起分类' : '展开分类'}</button>;
  const actions = selectedNode && <div className="local-graph-actions">
    {toggleButton}
    {more}
    {global && selectedEntity && <>
      <button disabled={busy || neighbors.isFetching || !(nextNeighbors?.nodes.length || (!atLimit && neighbors.hasNextPage))}
        onClick={() => void explore()}>{exploring ? '正在探索…' : '探索更多'}</button>
      {neighbors.isError && !neighbors.data && <button onClick={() => void neighbors.refetch()}>重试</button>}
      <small>已载入 {directPeers.size} / {pages[0]?.total ?? '…'}</small>
    </>}
    <Link domain={domain} to={nodeAddress(selectedNode)} onClickCapture={event => {
      if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) dialog.current?.close();
    }}>打开详情</Link>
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
          <span role={errorMessage ? 'alert' : 'status'} title={errorMessage || graphMessage || undefined}>{counts}{(errorMessage || graphMessage) && ` · ${errorMessage || graphMessage}`}</span>
          <button onClick={reset}>重置图谱</button>
        </div>
        <GraphWorkspace canvas={canvas} actions={actions} detail={selectedEntity ? <>
          <EntityDetail key={selectedEntity.id} node={{ id: selectedEntity.id, label: selectedEntity.label, category: selectedEntity.entity?.typeLabel, data: detail.data?.frontmatter }}
            color={colors.get(selectedEntity.entity?.type ?? '')} directNeighborCount={pages[0]?.total ?? directPeers.size} />
          {fields.length > 0 && <details><summary>属性</summary><dl>{fields.map(field => <div key={field} className="local-graph-field"><dt>{field}</dt><dd>{String(detail.data?.frontmatter?.[field])}</dd></div>)}</dl></details>}
          {detail.error && <p role="alert">{detail.error.message}</p>}
        </> : selectedNode ? <h3><span className="local-graph-dot" style={{ backgroundColor: getNodeColor(nodeName(selectedNode)) }} />{nodeName(selectedNode)} <small>{selectedNode.count} 个实体</small></h3>
          : <p>选择节点，查看属性和关联范围。</p>}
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
        已选中「{selectedNode.label}」 {toggleButton} {more} <Link domain={domain} to={nodeAddress(selectedNode)}>{selectedNode.kind === 'group' ? '打开子分类' : '打开页面'}</Link>
      </p>
    )}
  </>;
}

export function FolderScopeGraph({ domain, folderId, global = false, expandedOnly, externalOpen, onDismiss }: { expandedOnly?: boolean; externalOpen?: boolean; onDismiss?: () => void; domain: string; folderId: string; global?: boolean }) {
  const orders = useAggregationOrders();
  const params = new URLSearchParams({ folder: folderId, graph_orders: JSON.stringify(orders) });
  const query = useQuery({
    queryKey: [global ? 'global-graph' : 'folder-graph', domain, folderId, orders],
    queryFn: ({ signal }) => read<ScopeGraphResponse>(base + '/' + encodeURIComponent(domain) + (global ? '/global-graph' : '/folder-graph?' + params), signal),
  });
  if (!query.data && !query.error) return global ? <p role="status">正在读取全局图谱…</p> : null;
  if (query.data?.count === 0) return global ? <p>当前业务域暂无图谱节点。</p> : null;
  return <section aria-label="范围图谱" className="folder-scope-graph">

    {!expandedOnly && <h2 className="folder-group-title">{global ? '全局图谱' : '范围图谱'}</h2>}
    {query.error ? <p role="alert">{query.error.message}</p> : query.data && <>
      <ScopeGraph title={global ? '全局图谱' : scopeTitle(folderId) + '的范围图谱'} {...{ global, expandedOnly, externalOpen, onDismiss }} key={JSON.stringify([domain, folderId, orders])} data={query.data} domain={domain} contextId={JSON.stringify([domain, folderId, orders])} path={[]} matchFirstAny={false} />
    </>}
  </section>;
}

/** 维度值页：计数 + scope 说明（含清除）+ 关系子图 + 按目录分组的实体列表。 */
export function DimensionValue({ domain, field, value, scope, path, matchFirstAny = false }: { domain: string; field: string; value: string; scope: string; path: DimensionPath; matchFirstAny?: boolean }) {
  const orders = useAggregationOrders();
  const query = useQuery(dimensionValueQuery(domain, field, value, scope, path, matchFirstAny, orders));
  const data = query.data;
  return (
    <div className="dim-value">
      {path.length > 0 && <nav className="breadcrumb" aria-label="分类路径">
        <Link domain={domain} to={address(domain, scope ? '/' + scope : '/', true)}>{scope || '根目录'}</Link>
        {path.map(([key, entry], i) => <span key={i} className="breadcrumb-seg">
          <span aria-hidden="true">›</span>
          {i === path.length - 1 ? <span aria-current="page"><small>{key}</small> {entry}</span> :
            <Link domain={domain} to={classificationAddress(domain, scope, path.slice(0, i + 1), matchFirstAny)}><small>{key}</small> {entry}</Link>}
        </span>)}
      </nav>}
      <h1 className="page-title">
        {value}
        <span className="dim-field-badge">{field}</span>
      </h1>
      {query.error ? <p role="alert">{(query.error as Error).message}</p> : !data ? (
        <p className="dim-status">正在统计维度值…</p>
      ) : (
        <>
          <div className="dim-filter-bar">
            <span>共 {data.count} 个实体</span>
            {scope && (
              <span className="dim-scope-chip">
                来自 {scopeTitle(scope)}
                <button type="button" aria-label="清除范围" onClick={() => navigate(dimensionAddress(domain, field, value))}>×</button>
              </span>
            )}
          </div>

          <ScopeGraph title={value + '的范围图谱'} key={JSON.stringify([domain, scope, field, value, path, orders])} data={data} domain={domain} contextId={JSON.stringify([domain, field, value, scope, path, orders])}
            path={path.length ? path : [[field, value]]} matchFirstAny={!path.length || matchFirstAny} />

          <div className="dim-group-list">
            {path.length > 0 ? (
              <ClassificationContents domain={domain} folderId={scope ? '/' + scope : '/'} path={path} matchFirstAny={matchFirstAny} />
            ) : data.groups.map(group => (
              <section className="dim-group" key={group.folder}>
                <h3 className="dim-group-title">
                  {group.title}
                  <span className="dim-group-count">{group.pages.length}</span>
                </h3>
                <ClassificationContents domain={domain} folderId={group.folder} path={[[field, value]]} matchFirstAny />
              </section>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
