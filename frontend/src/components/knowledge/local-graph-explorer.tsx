import { entityGraph, subjectTitle, edgeKey, type Batch } from './graph-data';
import { GraphWorkspace } from '../graph/graph-workspace';
import { EntityDetail } from '../graph/entity-detail';
import { selectionStates } from '@/lib/graph-presentation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { Crosshair, Network, X } from 'lucide-react';
import { RelatedNodeList } from '../graph/associated-node--list';
import { getRelatedNodes } from '@/lib/related-nodes';
import type { DisplaySettings, GraphData } from '@/types/graph';
import { ExplorerCanvas } from '../graph/explorer-canvas';
import { getNodeColor } from '@/lib/graph-color';
import type { Projection, ViewNode } from '@/types/graph-view';
import { address, subjectKey, neighborsQuery, pageQuery, Link, type NeighborNode } from './util';

export type GraphSettings = {
  highlight?: { depth: number; depthMax: number; directRelations: number; directRelationsMax: number };
  explore?: { m: number; n: number; mMax: number; nMax: number };
  display?: Partial<DisplaySettings>;
  batchLoad?: { pageSize: number; pageSizeMax: number };
  maxTotalNodes?: number;
};

function Dot({ node, colors }: { node: ViewNode; colors: Map<string, string> }) {
  return <span aria-hidden="true" className="local-graph-dot" style={{ backgroundColor: node.kind === 'group' ? '#818cf8' : colors.get(node.entity?.type ?? '') ?? getNodeColor(node.entity?.type) }} />;
}

export function LocalGraphExplorer({ domain, page, graph, config, groupedView, grouped, setGrouped, selection, select, setExtra, toggleGroup, moreGroups, reset, prefs, close, colors }: {
  colors: Map<string, string>; domain: string; page: NeighborNode; graph: ReturnType<typeof entityGraph>; config?: GraphSettings; groupedView: Projection;
  reset: () => void; prefs?: {depth:number;neighbors:number;layers:number;breadth:number;batch:number;tracking:boolean};
  moreGroups?: { label: string; load: () => void };
  grouped: boolean; setGrouped: (value: boolean) => void; selection: string | null; select: (id: string | null) => void;
  setExtra: React.Dispatch<React.SetStateAction<Batch[]>>; toggleGroup: (node: ViewNode) => void; close: () => void;
}) {
  const [filter, setFilter] = useState<string[]>([]);
  const [hover, setHover] = useState<string | null>(null);
  const client = useQueryClient();
  const busy = useRef(false);
  const active = useRef(true);
  useEffect(() => { active.current = true; return () => { active.current = false; }; }, []);
  const [expanding, setExpanding] = useState(false);
  const [expandMessage, setExpandMessage] = useState('');
  const [history, setHistory] = useState<string[]>([]);
  const depth = prefs?.depth ?? config?.highlight?.depth ?? 1;
  const limit = prefs?.neighbors ?? config?.highlight?.directRelations ?? 5;
  const tracking = prefs?.tracking ?? config?.display?.trackSelectedNode ?? true;
  function choose(id: string | null, toggle = true) {
    setExpandMessage('');
    setHover(null);
    if (!id || (id === selection && toggle)) { select(null); setFilter([]); return; }
    if (selection && selection !== id) setHistory(prev => [...prev, selection]);
    select(id);
  }
  const capacity = config?.maxTotalNodes === 0 ? Infinity : config?.maxTotalNodes ?? 100;
  const batchSize = prefs?.batch ?? config?.batchLoad?.pageSize ?? 5;
  const view = grouped ? groupedView : graph.view;
  const selected = view.nodes.find(n => n.id === selection);
  const target = selected ?? view.nodes.find(n=>n.id===page.id);
  const record = selected && graph.records.get(selected.id);
  const detail = useQuery({ ...pageQuery(domain, false, selected?.id ?? ''), enabled: !!record });
  const targetRecord = target && graph.records.get(target.id);
  const neighborOptions = neighborsQuery(domain, target?.id ?? '');
  const neighbors = useInfiniteQuery({ ...neighborOptions, queryKey: [...neighborOptions.queryKey, 'explorer'], enabled: !!targetRecord });
  const visibleEdges = useMemo(() => new Set(graph.view.edges.map(e => e.id)), [graph.view]);
  const pending = neighbors.data?.pages.some(p => p.edges.some(e => !visibleEdges.has(edgeKey(e))));
  const data = useMemo<GraphData>(() => ({
    nodes: view.nodes.map(n => {
      const body = graph.records.get(n.id);
      return { id: n.id, label: n.label, category: body ? subjectTitle(body) : '聚合分类',
        style: { fill: body ? colors.get(subjectKey(body)) ?? getNodeColor(subjectKey(body)) : '#818cf8' } };
    }),
    edges: view.edges.map(e => ({ ...e, label: e.kind === 'membership' ? '聚合成员' : '引用' })),
  }), [view, graph.records, colors]);
  const traversal = useMemo(() => selected?.kind === 'group' ? data : {
    nodes: data.nodes.filter(n=>graph.records.has(n.id)), edges:view.edges.filter(e=>e.kind==='relation')
  }, [selected?.kind,data,graph.records,view]);
  const range = useMemo(() => selected ? getRelatedNodes(traversal, selected.id, limit, depth) : null,
    [traversal, selected, limit, depth]);
  const colorsByName = useMemo(() => new Map(data.nodes.map(n => [n.category!, n.style!.fill!])), [data]);
  const categories = useMemo(() => [...colorsByName.keys()].sort((a,b) => a.localeCompare(b,'zh')), [colorsByName]);
  const elementStates = useMemo(() => selectionStates(data, selected?.id ?? null, hover,
    range?.visibleData ?? null, range?.treeEdgeIds, filter), [data, selected, hover, range, filter]);
  const relatedNodes = useMemo(() => {
    if (!selected || !range) return [];
    const direction = new Map<string, Set<string>>();
    for (const e of view.edges) {
      const outgoing = e.source === selected.id;
      if (!outgoing && e.target !== selected.id) continue;
      const peer = outgoing ? e.target : e.source;
      const labels = direction.get(peer) ?? new Set<string>();
      labels.add(e.kind === 'membership' ? '聚合成员' : outgoing ? '引用' : '被引用');
      direction.set(peer, labels);
    }
    return range.relatedNodes.map(n => ({ ...n, relationLabel: direction.has(n.id) ? [...direction.get(n.id)!].join('、') : n.relationLabel }));
  }, [range, selected, view]);
  const fm = detail.data?.frontmatter;
  const fields = (detail.data?.display_fields ?? Object.keys(fm ?? {})).filter(f => f !== 'title' && fm?.[f] != null);
  async function explore() {
    if (!target || busy.current || graph.records.size >= capacity) return;
    busy.current = true;
    setExpanding(true);
    try {
      const pages = pending ? neighbors.data?.pages : (await neighbors.fetchNextPage()).data?.pages;
      if (!pages || !active.current) return;
      const knownPeers = new Set(graph.view.edges.flatMap(e => e.source === target.id ? [e.target] : e.target === target.id ? [e.source] : []));
      const nodes = pages.flatMap(p => p.nodes).filter(n => !knownPeers.has(n.id)).slice(0, Math.min(batchSize, capacity - graph.records.size));
      const ids = new Set(nodes.map(n => n.id));
      const edges = pages.flatMap(p => p.edges).filter(e => ids.has(e.source) || ids.has(e.target));
      if (nodes.length) setExtra(prev => [...prev, { parent: target.id, nodes, edges }]);
    } catch (error) {
      if (active.current) setExpandMessage((error as Error).message);
    } finally {
      busy.current = false;
      if (active.current) setExpanding(false);
    }
  }
  const layers = prefs?.layers ?? config?.explore?.n ?? 1;
  const breadth = prefs?.breadth ?? config?.explore?.m ?? 5;
  async function expandLayers(node: ViewNode) {
    choose(node.id, false);
    if (node.kind === 'group') { toggleGroup(node); return; }
    if (busy.current) return;
    busy.current = true;
    setExpanding(true);
    setExpandMessage('');
    try {
      const batches: Batch[] = [];
      const visited = new Set([node.id]);
      const onCanvas = new Set(graph.records.keys());
      const addedEdges = new Set(visibleEdges);
      let frontier = [node.id];
      for (let level = 0; level < layers && frontier.length; level++) {
        const next: string[] = [];
        for (const parent of frontier) {
          const query = neighborsQuery(domain, parent);
          const batch: Batch = { parent, nodes: [], edges: [] };
          let offset = 0;
          let traversed = 0;
          while (traversed < breadth && onCanvas.size < capacity) {
            const slice = await client.fetchQuery({
              queryKey: [...query.queryKey, 'batch', offset], staleTime: query.staleTime,
              queryFn: ({ signal }) => query.queryFn({ pageParam: offset, signal }),
            });
            if (!active.current) return;
            for (const peer of slice.nodes) {
              if (visited.has(peer.id)) continue;
              visited.add(peer.id);
              batch.nodes.push(peer);
              onCanvas.add(peer.id);
              next.push(peer.id);
              traversed++;
              if (traversed === breadth || onCanvas.size >= capacity) break;
            }
            for (const e of slice.edges) {
              const key = edgeKey(e);
              if (onCanvas.has(e.source) && onCanvas.has(e.target) && !addedEdges.has(key)) {
                addedEdges.add(key);
                batch.edges.push(e);
              }
            }
            offset += slice.nodes.length;
            if (!slice.more || !slice.nodes.length) break;
          }
          if (batch.nodes.length || batch.edges.length) batches.push(batch);
          if (onCanvas.size >= capacity) break;
        }
        frontier = next;
        if (onCanvas.size >= capacity) break;
      }
      if (batches.length) setExtra(prev => [...prev, ...batches]);
      if (onCanvas.size >= capacity) setExpandMessage('已达到探索节点上限');
      else if (onCanvas.size === graph.records.size) setExpandMessage('此范围内的关联已经显示');
    } catch (error) {
      if (active.current) setExpandMessage(error instanceof Error ? error.message : '图谱展开失败');
    } finally {
      busy.current = false;
      if (active.current) setExpanding(false);
    }
  }
  function category(n: ViewNode) {
    const body = graph.records.get(n.id);
    return body ? subjectTitle(body) : '聚合分类';
  }
  return <>
    <div className="local-graph-heading">
      <Network size={19} aria-hidden="true" /><h2>{page.title}的关联图谱</h2>
      <button className="local-graph-close" aria-label="关闭图谱" onClick={close}><X size={18} /></button>
    </div>
    <div className="local-graph-toolbar">
      <span>{view.nodes.length} 个节点 / {view.edges.length} 条连线</span>
      {groupedView.nodes.some(n => n.kind === 'group') && <label><input type="checkbox" checked={grouped} onChange={e => { const next = e.target.checked ? groupedView : graph.view;
        setGrouped(e.target.checked);
        if (selection && !next.nodes.some(n => n.id === selection)) select(page.id); }} />按维度聚合</label>}
      <button onClick={reset}>重置图谱</button>
      <button disabled={!history.length} onClick={() => { select(history[history.length - 1]); setHistory(prev => prev.slice(0, -1)); setHover(null); }}>上一节点</button>
      <button onClick={() => choose(page.id, false)}><Crosshair size={15} />选中中心节点</button>
    </div>
    <div className="local-graph-actions">
      <strong>{selected?.label ?? page.title}</strong>
      {selected?.kind === 'group' ? <>
        <button onClick={()=>toggleGroup(selected)}>{selected.expanded ? '收起分类':'展开分类'}</button>
        {selected.expanded && moreGroups && <button onClick={moreGroups.load}>{moreGroups.label}</button>}
      </> : <>
        <button disabled={!target || expanding || graph.records.size >= capacity} onClick={()=>target && void expandLayers(target)}>
          {expanding ? '正在探索…' : '探索 '+layers+' 跳'}</button>
        <small>每个实体最多 {breadth} 个邻居</small>
        <button disabled={!targetRecord || expanding || neighbors.isFetching || !(pending || neighbors.hasNextPage) || graph.records.size >= capacity}
          onClick={()=>void explore()}>更多直接关联</button>
        {targetRecord && <small>已载入 {new Set(graph.view.edges.flatMap(e=>e.source===targetRecord.id?[e.target]:e.target===targetRecord.id?[e.source]:[])).size} / {neighbors.data?.pages[0]?.total ?? '…'}</small>}
        {record && record.id!==page.id && <Link domain={domain} to={address(domain,record.id)}>打开知识页 ↗</Link>}
      </>}
      {expandMessage && <small role="status">{expandMessage}</small>}
    </div>
    <GraphWorkspace canvas={<ExplorerCanvas categoryColors={colors} frameBeforeEntry view={view} contextId={page.id}
        display={config?.display} elementStates={elementStates} trackSelection={tracking} selectedId={selected?.id ?? null} onHover={setHover} onSelect={n => choose(n.id)} onClear={() => choose(null)} onToggle={toggleGroup} onExplore={n => void expandLayers(n)} />}
      legend={<ul className="local-graph-legend" aria-label="主体图例">{[...colorsByName].map(([label, color]) =>
          <li key={label}><span className="local-graph-dot" style={{ backgroundColor: color }} />{label}</li>)}</ul>}
      detail={<>
          {selected ? <>
            {record ? <EntityDetail key={record.id} node={{ id: record.id, label: selected.label, category: category(selected), data: fm }}
              color={colors.get(subjectKey(record))} directNeighborCount={new Set(view.edges.filter(e => e.source === record.id || e.target === record.id).map(e => e.source === record.id ? e.target : e.source)).size} />
              : <h3><Dot colors={colors} node={selected} />{selected.label}</h3>}
            <dl>
              {fields.map(f => <div className="local-graph-field" key={f}><dt>{f}</dt><dd>{Array.isArray(fm![f]) ? (fm![f] as unknown[]).join('、') : typeof fm![f] === 'object' ? JSON.stringify(fm![f]) : String(fm![f])}</dd></div>)}
            </dl>
            {detail.error && record && <p role="alert">{detail.error.message}</p>}

          </> : <p>选择节点，查看属性和关联范围。</p>}
        </>}
      related={<>
          <RelatedNodeList relatedNodes={relatedNodes} selectedNodeId={selected?.id ?? null} highlightedNodeId={hover}
            selectNode={choose} highlightNode={setHover} categoryFilter={filter} setCategoryFilter={setFilter}
            categoryOptions={categories} categoryColorMap={colorsByName} />
          {neighbors.error && record && <p role="alert">{neighbors.error.message} <button onClick={() => void neighbors.refetch()}>重试</button></p>}
        </>} />
  </>;
}
