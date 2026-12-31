import type { GraphData } from '@/types/graph';
import type { Projection, ViewEdge, ViewNode } from '@/types/graph-view';

// Each expanded group has one parent. A shared entity can belong to several branches.
export function routeGroupRelations(nodes: ViewNode[], edges: ViewEdge[]) {
  const groups = new Set(nodes.filter(node => node.kind === 'group').map(node => node.id));
  const parents = new Map<string, ViewEdge>();
  for (const edge of edges) {
    if (edge.kind === 'membership' && groups.has(edge.target)) parents.set(edge.target, edge);
  }
  const paths = new Map<string, ViewEdge[]>();
  for (const edge of edges) {
    if (edge.kind !== 'membership' || groups.has(edge.target)) continue;
    const path = [edge];
    let parent = parents.get(edge.source);
    while (parent) {
      path.unshift(parent);
      parent = parents.get(parent.source);
    }
    if (path.length > 1) paths.set(JSON.stringify([path[0].source, edge.target]), path);
  }
  const routedRelations: NonNullable<Projection['routedRelations']> = [];
  const visible = edges.filter(edge => {
    if (edge.kind !== 'relation') return true;
    const path = paths.get(JSON.stringify([edge.source, edge.target])) ?? paths.get(JSON.stringify([edge.target, edge.source]));
    if (!path) return true;
    routedRelations.push({ ...edge, path });
    return false;
  });
  return { edges: visible, routedRelations };
}

export function projectGraphData(data: GraphData, overlay?: GraphData): Projection {
  const rootId = data.nodes[0]?.id ?? '';
  const nodes = [...data.nodes, ...(overlay?.nodes ?? [])].map((n): ViewNode => ({
    id: n.id, label: n.label, style: n.style, depth: 0,
    kind: n.data?.kind === 'aggregate' ? 'group' : n.id === rootId ? 'anchor' : 'entity',
    entity: { id: n.id, label: n.label, type: n.category ?? '', typeLabel: n.category, properties: {} },
  }));
  return { rootId, nodes, total: data.nodes.length, edges: [
    ...data.edges.map(e => ({ ...e, kind: 'relation' as const })),
    ...(overlay?.edges ?? []).map(e => ({ ...e, kind: 'membership' as const })),
  ] };
}

/** One set of states for the canvas, derived from the same traversal as the inspector. */
export function selectionStates(data: GraphData, selected: string | null, hover: string | null,
  visible: GraphData | null, treeEdges: Set<string> | undefined, categories: string[], routes?: Projection['routedRelations']) {
  const active = new Set((visible ?? data).nodes
    .filter(n => n.id === selected || !categories.length || categories.includes(n.category ?? ''))
    .map(n => n.id));
  const states: Record<string, string[]> = {};
  for (const n of data.nodes) {
    states[n.id] = n.id === selected ? ['selected'] : !active.has(n.id) ? ['muted']
      : n.id === hover ? ['highlighted'] : selected && visible ? ['related'] : [];
  }
  for (const e of data.edges) {
    const included = active.has(e.source) && active.has(e.target);
    states[e.id] = selected ? [included && treeEdges?.has(e.id) ? 'related' : 'muted'] : included ? [] : ['muted'];
  }
  for (const route of routes ?? []) {
    if (!treeEdges?.has(route.id) || !active.has(route.source) || !active.has(route.target)) continue;
    for (const edge of route.path) {
      states[edge.id] = ['related'];
      if (!active.has(edge.target)) states[edge.target] = ['related'];
    }
  }
  return states;
}
