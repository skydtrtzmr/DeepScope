import { useMemo, useState } from 'react';
import { useQueries, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { ExplorerCanvas } from '../graph/explorer-canvas';
import { useAggregationOrders, useSubjectColors } from './aggregation-preferences';
import { ClassificationContents } from './folder-listing';
import type { Projection, ViewNode } from '@/types/graph-view';
import { address, base, classificationAddress, dimensionAddress, dimensionValueQuery, Link, navigate, read, subjectKey, type DimensionPath, type ScopeGraphResponse, type DimensionValueResponse } from './util';


/** scope 转展示名：取路径最后一段（“任务/年度” → “年度”）。 */
function scopeTitle(scope: string): string {
  return scope.split('/').filter(Boolean).pop() ?? scope;
}

function combineBranches(results: UseQueryResult<DimensionValueResponse>[]) {
  return { data: results.map(r => r.data), loading: results.some(r => r.isFetching), error: results.find(r => r.error)?.error?.message };
}

function ScopeGraph({ data, domain, contextId, path, matchFirstAny }: {
  data: ScopeGraphResponse; domain: string; contextId: string; path: DimensionPath; matchFirstAny: boolean;
}) {
  const colors = useSubjectColors(domain);
  const [selected, select] = useState<string | null>(null);

  const orders = useAggregationOrders();
  type Branch = { folder: string; path: DimensionPath };
  const [expanded, setExpanded] = useState<Record<string, Branch>>({});
  const children = useQueries({ queries: Object.values(expanded).map(branch => {
    const [field, value] = branch.path[branch.path.length - 1];
    return dimensionValueQuery(domain, field, value, branch.folder, branch.path, matchFirstAny, orders);
  }), combine: combineBranches });
  const { view, branches } = useMemo(() => {
    const nodes = new Map<string, ViewNode>();
    const edges = new Map<string, Projection['edges'][number]>();
    const branches = new Map<string, Branch>();
    const batches = new Map(Object.keys(expanded).map((id, i) => [id, children.data[i]]));
    const add = (graph: ScopeGraphResponse, prefix: DimensionPath, parentId?: string) => {
      const ids = new Map<string, string>();
      for (const n of graph.subgraph.nodes) {
        const group = n.classification;
        const trail: DimensionPath = group ? [...prefix, [group.field, group.value]] : prefix;
        const id = group ? 'group:' + JSON.stringify([group.folder, trail]) : n.id;
        if (nodes.size >= 100 && !nodes.has(id)) continue;
        ids.set(n.id, id);
        if (group) branches.set(id, { folder: group.folder, path: trail });
        nodes.set(id, { id, label: group ? group.field + '：' + n.title + '（' + group.count + '）' : n.title,
          kind: group ? 'group' : 'entity', count: group?.count, parentId, depth: prefix.length - path.length + 1, expanded: !!expanded[id],
          entity: group ? undefined : { id, label: n.title, type: subjectKey(n), properties: {} } });
        if (parentId) {
          const key = JSON.stringify(['member', parentId, id]);
          edges.set(key, { id: key, source: parentId, target: id, kind: 'membership' });
        }
      }
      for (const e of graph.subgraph.edges) {
        const source = ids.get(e.source), target = ids.get(e.target);
        if (!source || !target) continue;
        const id = JSON.stringify([source, target]);
        edges.set(id, { id, source, target, kind: 'relation' });
      }
      for (const id of ids.values()) {
        const child = batches.get(id), branch = branches.get(id);
        if (child && branch) add(child, branch.path, id);
      }
    };
    add(data, path);
    return { view: { nodes: [...nodes.values()], edges: [...edges.values()], total: data.count, rootId: '' }, branches };
  }, [data, path, expanded, children.data]);
  const selectedNode = view.nodes.find(n => n.id === selected);
  function toggle(node: ViewNode) {
    const branch = branches.get(node.id);
    if (!branch) return;
    setExpanded(old => {
      const next = { ...old };
      if (next[node.id]) delete next[node.id]; else next[node.id] = branch;
      return next;
    });
  }
  function nodeAddress(node: ViewNode) {
    const branch = branches.get(node.id);
    return branch ? classificationAddress(domain, branch.folder, branch.path, matchFirstAny) : address(domain, node.id);
  }
  return <>
    {data.count > 0 && (
      <div className="graph-outer dim-subgraph">
        <div className="knowledge-graph">
          <ExplorerCanvas
            categoryColors={colors} frameBeforeEntry wheelZoom={false} controls
            key={contextId}
            contextId={contextId}
            view={view}
            selectedId={selected}
            onSelect={(node: ViewNode) => select(old => old === node.id ? null : node.id)}
            onToggle={toggle}
            onOpen={node => navigate(nodeAddress(node))}
            onClear={() => select(null)}
          />
        </div>
      </div>
    )}
    {data.subgraph.nodes.some(node => node.classification) && <p className="dim-status">图谱覆盖 {data.subgraph.represented ?? data.subgraph.nodes.length} / {data.count} 个实体</p>}
    {children.loading && <p role="status">正在加载分类…</p>}
    {children.error && <p role="alert">{children.error}</p>}
    {Object.keys(expanded).length > 0 && view.nodes.length >= 100 && <p>已达 100 个节点，可打开子分类继续查看。</p>}
    {selectedNode && (
      <p className="dim-selected-hint">
        已选中「{selectedNode.label}」 {selectedNode.kind === 'group' && <button onClick={() => toggle(selectedNode)}>{selectedNode.expanded ? '收起分类' : '展开分类'}</button>}  <Link domain={domain} to={nodeAddress(selectedNode)}>{selectedNode.kind === 'group' ? '打开子分类' : '打开页面'}</Link>
      </p>
    )}
  </>;
}

export function FolderScopeGraph({ domain, folderId }: { domain: string; folderId: string }) {
  const orders = useAggregationOrders();
  const params = new URLSearchParams({ folder: folderId, graph_orders: JSON.stringify(orders) });
  const query = useQuery({
    queryKey: ['folder-graph', domain, folderId, orders],
    queryFn: ({ signal }) => read<ScopeGraphResponse>(base + '/' + encodeURIComponent(domain) + '/folder-graph?' + params, signal),
  });
  if (!query.data && !query.error) return null;
  if (query.data?.count === 0) return null;
  return <section aria-label="范围图谱" className="folder-scope-graph">
    <h2 className="folder-group-title">范围图谱</h2>
    {query.error ? <p role="alert">{query.error.message}</p> : query.data && <>
      {query.data.subgraph.truncated && <p className="dim-truncated">图谱展示前 {query.data.subgraph.nodes.length} 个节点</p>}
      <ScopeGraph key={JSON.stringify([domain, folderId, orders])} data={query.data} domain={domain} contextId={JSON.stringify([domain, folderId, orders])} path={[]} matchFirstAny={false} />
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
            {data.subgraph.truncated && <span className="dim-truncated">图谱展示前 {data.subgraph.nodes.length} 个节点</span>}
          </div>

          <ScopeGraph key={JSON.stringify([domain, scope, field, value, path, orders])} data={data} domain={domain} contextId={JSON.stringify([domain, field, value, scope, path, orders])}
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
