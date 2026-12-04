import type { Projection, ViewNode } from '@/types/graph-view';

export type ScopeBatch = { source: string; nodes: ViewNode[]; edges: Projection['edges'] };

export function scopeRelationId(source: string, target: string) {
  return JSON.stringify([source, target]);
}

export function takeScopeBatch(view: Projection, available: ScopeBatch, batchSize: number, capacity: number): ScopeBatch {
  const visible = new Set(view.nodes.map(node => node.id));
  const existing = new Set(view.edges.map(edge => edge.id));
  const missing = available.edges.filter(edge => !existing.has(edge.id));
  const pending = new Set(missing.map(edge => edge.source === available.source ? edge.target : edge.source));
  const admitted = new Map<string, ViewNode>();
  let slots = capacity - visible.size;
  for (const node of available.nodes) {
    if (!pending.has(node.id) || admitted.has(node.id)) continue;
    if (!visible.has(node.id)) {
      if (slots <= 0) continue;
      slots--;
    }
    admitted.set(node.id, node);
    if (admitted.size === batchSize) break;
  }
  return { source: available.source, nodes: [...admitted.values()], edges: missing.filter(edge =>
    admitted.has(edge.source === available.source ? edge.target : edge.source)) };
}

export function appendScopeBatches(view: Projection, batches: ScopeBatch[], subjects: Map<string, string>, capacity: number): Projection {
  if (!batches.length) return view;
  const nodes = new Map(view.nodes.map(node => [node.id, node]));
  const edges = new Map(view.edges.map(edge => [edge.id, edge]));
  for (const batch of batches) {
    if (!nodes.has(batch.source)) continue;
    for (const node of batch.nodes) {
      if (nodes.has(node.id) || nodes.size >= capacity) continue;
      const subjectId = subjects.get(node.entity?.type ?? '');
      const parent = nodes.get(subjectId ?? batch.source);
      nodes.set(node.id, { ...node, kind: 'entity', parentId: parent?.id, depth: (parent?.depth ?? 0) + 1 });
      if (subjectId && parent) {
        const id = JSON.stringify(['member', subjectId, node.id]);
        edges.set(id, { id, source: subjectId, target: node.id, kind: 'membership' });
      }
    }
    for (const edge of batch.edges) {
      if (nodes.has(edge.source) && nodes.has(edge.target) && !edges.has(edge.id)) edges.set(edge.id, edge);
    }
  }
  return { ...view, nodes: [...nodes.values()], edges: [...edges.values()] };
}
