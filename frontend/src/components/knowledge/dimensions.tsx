import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { Network, X } from 'lucide-react';
import { GraphMembers, nodeName } from './graph-members';
import { subjectTitle } from './graph-data';
import { GraphWorkspace } from '../graph/graph-workspace';
import { ExplorerCanvas } from '../graph/explorer-canvas';
import { useAggregationOrders, useSubjectColors } from './aggregation-preferences';
import { useGraphPreferences } from './graph-preferences';
import { ClassificationContents } from './folder-listing';
import type { Projection, ViewNode } from '@/types/graph-view';
import { groupRelatedEntities } from '@/lib/related-nodes';
import { address, base, classificationAddress, dimensionAddress, dimensionValueQuery, pageQuery, Link, navigate, read, subjectKey, type DimensionPath, type ScopeGraphResponse, } from './util';


/** scope 转展示名：取路径最后一段（“任务/年度” → “年度”）。 */
function scopeTitle(scope: string): string {
  return scope.split('/').filter(Boolean).pop() ?? scope;
}

function combineBranches(results: UseQueryResult<ScopeGraphResponse>[]) {
  return { data: results.map(r => r.data), loading: results.some(r => r.isFetching),
    pending: results.some(r => r.isPending), error: results.find(r => r.error)?.error?.message };
}

const NODE_LIMIT = 100;

function ScopeGraph({ data, domain, contextId, path, matchFirstAny, title, expandedOnly, externalOpen, onDismiss }: {
  title: string; expandedOnly?: boolean; externalOpen?: boolean; onDismiss?: () => void;
  data: ScopeGraphResponse; domain: string; contextId: string; path: DimensionPath; matchFirstAny: boolean;
}) {
  const colors = useSubjectColors(domain);
  const [selected, select] = useState<string | null>(null);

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
        const id = JSON.stringify([source, target]);
        edges.set(id, { id, source, target, kind: 'relation', label: e.count ? e.count + ' 条引用' : undefined });
      }
      for (const id of ids.values()) {
        const child = branchData.get(id), branch = branches.get(id);
        if (child && branch && !shown.has(id)) add(child, branch.path, id, depth + 1);
      }
    };
    add(data, path);
    return { view: { nodes: [...nodes.values()], edges: [...edges.values()], total: data.count, rootId: '' }, branches, branchData, shown };
  }, [data, path, expanded, children.data]);
  const selectedNode = view.nodes.find(n => n.id === selected);
  const remainingSlots = NODE_LIMIT - view.nodes.length;
  const atLimit = remainingSlots === 0;
  const nextBatchSize = Math.min(batchSize, remainingSlots);
  const expansionDisabled = atLimit || preferences.isPending || children.pending;
  function toggle(node: ViewNode) {
    const branch = branches.get(node.id);
    if (!branch) return;
    select(node.id);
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
  const canvas = <ExplorerCanvas
            categoryColors={colors} frameBeforeEntry wheelZoom={false} controls
            key={contextId}
            contextId={contextId}
            view={view}
            selectedId={selected}
            onSelect={(node: ViewNode) => select(old => old === node.id ? null : node.id)}
            onToggle={toggle}
            onOpen={node => navigate(nodeAddress(node))}
            onClear={() => select(null)}
          />;
  const branch = selectedNode && branches.get(selectedNode.id);
  const selectedSubgraph = selectedNode && branchData.get(selectedNode.id)?.subgraph;
  const visibleMembers = selectedNode ? shown.get(selectedNode.id) ?? 0 : 0;
  const more = selectedNode && selectedSubgraph && visibleMembers < selectedSubgraph.nodes.length &&
    <button disabled={expansionDisabled} onClick={() => setExpanded(old => {
      const entry = old[selectedNode.id];
      return entry ? { ...old, [selectedNode.id]: { ...entry, limit: entry.limit + nextBatchSize } } : old;
    })}>加载更多（已显示 {visibleMembers} / {selectedSubgraph.nodes.length}）</button>;
  const graphMessage = atLimit ? `已达 ${NODE_LIMIT} 个节点。可收起分类腾出空间，或打开分类详情查看。`
    : data.subgraph.truncated || selectedSubgraph?.truncated ? '还有节点可在详情页查看。' : '';
  const status = (graphMessage || children.loading || children.error) && <>
    {graphMessage && <span role="status">{graphMessage}</span>}
    {children.loading && <span role="status">正在加载分类…</span>}
    {children.error && <span role="alert">{children.error}</span>}
  </>;
  const detail = useQuery({ ...pageQuery(domain, false, selected ?? ''), enabled: large && selectedNode?.kind === 'entity' });
  const neighbors = new Set(view.edges.filter(edge => edge.kind === 'relation').flatMap(edge => edge.source === selected ? [edge.target] : edge.target === selected ? [edge.source] : []));
  const peers = view.nodes.filter(node => neighbors.has(node.id));
  const peerGroups = groupRelatedEntities(peers, node => node.entity?.typeLabel);
  const toggleButton = selectedNode && branch && <button disabled={!selectedNode.expanded && expansionDisabled}
    onClick={() => toggle(selectedNode)}>{selectedNode.expanded ? '收起分类' : '展开分类'}</button>;
  const actions = selectedNode && <div className="local-graph-actions">
    {toggleButton}
    {more}
    <Link domain={domain} to={nodeAddress(selectedNode)}>打开详情</Link>
  </div>;
  return <>
    {!expandedOnly && data.count > 0 && <div className="graph-outer dim-subgraph">
      <div className="knowledge-graph">{canvas}</div>
      <button className="scope-enlarge" title="放大图谱" aria-label="放大图谱" onClick={() => setLarge(true)}><Network size={17} /></button>
    </div>}
    <dialog ref={dialog} aria-label={title} className="knowledge-graph-dialog" onClose={() => { setLarge(false); onDismiss?.(); }}>
      {large && <>
        <div className="local-graph-heading"><Network size={19}/><h2>{title}</h2><small>{view.nodes.length} 个节点{view.edges.length > 0 && '，' + view.edges.length + ' 条连线'}</small><button onClick={() => { setExpanded({}); select(null); }}>重置图谱</button><button aria-label="关闭图谱" onClick={() => dialog.current?.close()}><X size={18}/></button></div>
        {status && <div className="local-graph-toolbar">{status}</div>}
        <GraphWorkspace canvas={canvas} detail={selectedNode ? <>
          <h3>{nodeName(selectedNode)} {branch && <small>{selectedNode.count} 个实体</small>}</h3>
          {actions}
          {selectedNode.kind === 'entity' && detail.data && <details><summary>属性</summary><dl>{Object.entries(detail.data.frontmatter ?? {}).filter(([key]) => key !== 'title').map(([key,value]) => <div key={key} className="local-graph-field"><dt>{key}</dt><dd>{String(value)}</dd></div>)}</dl></details>}
        </> : <p>选择节点查看详情</p>} related={selectedNode?.kind === 'group' ? <GraphMembers view={view} node={selectedNode} select={select} /> : selectedNode && <div className="scope-peer-list">
          <h3>关联实体 <small>{peers.length}</small></h3>
          {peerGroups.map(([category, nodes]) => <section key={category}>
            <h4 className="px-1.5 pt-2 pb-1 text-xs font-semibold text-muted-foreground">{category} <small>{nodes.length}</small></h4>
            {nodes.map(node => <button key={node.id} onClick={() => select(node.id)}>{node.label}</button>)}
          </section>)}
        </div>} />
      </>}
    </dialog>
    {!expandedOnly && data.subgraph.nodes.some(node => node.classification) && <p className="dim-status">图谱覆盖 {data.subgraph.represented ?? data.subgraph.nodes.length} / {data.count} 个实体</p>}
    {!expandedOnly && !large && status && <p className="dim-selected-hint">{status}</p>}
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
      <ScopeGraph title={global ? '全局图谱' : scopeTitle(folderId) + '的范围图谱'} {...{ expandedOnly, externalOpen, onDismiss }} key={JSON.stringify([domain, folderId, orders])} data={query.data} domain={domain} contextId={JSON.stringify([domain, folderId, orders])} path={[]} matchFirstAny={false} />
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
