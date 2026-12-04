import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendScopeBatches, scopeRelationId, takeScopeBatch } from '../src/lib/scope-graph.ts';

const source = { id: 'task', label: '任务', kind: 'entity', depth: 2 };
const subject = { id: 'person-group', label: '人员', kind: 'group', depth: 1, expanded: false };
const person = id => ({ id, label: id, kind: 'entity', depth: 0, entity: { type: '/人员' } });
const relation = (source, target) => ({ id: scopeRelationId(source, target), source, target, kind: 'relation' });
const first = person('first');
const second = person('second');
const available = { source: source.id, nodes: [first, second], edges: [relation(source.id, first.id), relation(second.id, source.id)] };
const subjects = new Map([['/人员', subject.id]]);
const base = { rootId: '', total: 12, nodes: [source, subject], edges: [] };

test('探索按批显示跨主体成员，保留真实关系方向和主体收起状态', () => {
  const firstBatch = takeScopeBatch(base, available, 1, 10);
  const result = appendScopeBatches(base, [firstBatch], subjects, 10);
  assert.deepEqual(result.nodes.map(node => node.id), [source.id, subject.id, first.id]);
  assert.equal(result.nodes[1].expanded, false);
  assert.equal(result.nodes[2].parentId, subject.id);
  assert.ok(result.edges.some(edge => edge.kind === 'membership' && edge.source === subject.id && edge.target === first.id));
  assert.deepEqual(result.edges.find(edge => edge.kind === 'relation'), available.edges[0]);
  const next = takeScopeBatch(result, available, 1, 10);
  assert.deepEqual(next.nodes, [second]);
  assert.deepEqual(next.edges, [available.edges[1]]);
});

test('主体展开后重用已探索的实体和成员线，且画布满时还能补上已有节点之间的关系', () => {
  const firstBatch = takeScopeBatch(base, available, 1, 10);
  const membership = { id: JSON.stringify(['member', subject.id, first.id]), source: subject.id, target: first.id, kind: 'membership' };
  const expanded = { ...base, nodes: [source, { ...subject, expanded: true }, { ...first, parentId: subject.id }], edges: [membership] };
  assert.deepEqual(takeScopeBatch(expanded, available, 5, 3).nodes, [first]);
  const result = appendScopeBatches(expanded, [firstBatch], subjects, 3);
  assert.equal(result.nodes.length, 3);
  assert.deepEqual(result.edges, [membership, available.edges[0]]);
  assert.deepEqual(takeScopeBatch(result, available, 5, 3).nodes, []);
});
