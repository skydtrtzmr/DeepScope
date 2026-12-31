import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectGraphData, routeGroupRelations, selectionStates } from '../src/lib/graph-presentation.ts';
import { groupRelatedEntities } from '../src/lib/related-nodes.ts';
import { formatCanvasDimension, formatCanvasNodeLabel, formatNodeLabel, nodeValueLabel } from '../src/lib/graph-label.ts';

test('图谱标题、维度和成员显示 WikiLink 别名，保留原始分组值', () => {
  const value = '[[ID0001|名字A]]';
  const node = { kind: 'entity', label: value, dimensionHint: { field: '所属客户', value } };
  assert.equal(formatCanvasNodeLabel(node), '名字A');
  assert.equal(formatCanvasDimension(node), '[所属客户] 名字A');
  const group = { kind: 'group', labelInfo: { role: 'dimension-group', subject: value, dimension: '所属客户', value } };
  assert.equal(formatCanvasNodeLabel(group), '名字A');
  assert.equal(formatCanvasDimension(group), '[所属客户] 名字A');
  assert.equal(formatNodeLabel(group), '名字A / 所属客户：名字A');
  assert.equal(nodeValueLabel(group), '名字A');
  assert.equal(group.labelInfo.value, value);
});

test('多个链接独立解析，无别名时显示目标，普通竖线保留', () => {
  const label = '[[ID1]]、[[ID2| ]]、[[ID3| 公司A|华东 ]] / 编号|车牌|车辆预约';
  assert.equal(formatCanvasNodeLabel({ kind: 'entity', label }), 'ID1、ID2、公司A|华东 / 编号|车牌|车辆预约');
});

test('知识库画布和详情标题只显示实体名称，通用图谱可显式开启类别', () => {
  const node = { kind: 'entity', label: '人员-00049', labelInfo: { role: 'entity', subject: '人员', value: '人员-00049' } };
  assert.equal(formatCanvasNodeLabel(node), '人员-00049');
  assert.equal(formatNodeLabel(node), '人员-00049');
  assert.equal(formatCanvasNodeLabel(node, true), '人员：人员-00049');
  const group = { kind: 'group', labelInfo: { role: 'dimension-group', subject: '人员', dimension: '专业', value: '仪控' } };
  assert.equal(formatCanvasNodeLabel(group), '人员');
  assert.equal(formatCanvasDimension(group), '[专业] 仪控');
  assert.equal(formatCanvasDimension(node), '');
  assert.equal(formatCanvasDimension({ ...node, dimensionHint: { field: '专业', value: '仪控' } }), '[专业] 仪控');
});

const a = { id: 'a', label: '人员甲', category: '员工', style: { fill: '#339966' } };
const b = { id: 'b', label: '设备乙', category: '设备' };
const c = { id: 'c', label: '工单丙', category: '工单' };
const data = { nodes: [a,b,c], edges: [
  { id: 'ab', source: 'b', target: 'a', label: '负责人' },
  { id: 'bc', source: 'b', target: 'c', label: '报修' },
] };

test('模型和预览沿用实体 ID、主体色、真实边方向及额外聚合节点', () => {
  const view = projectGraphData(data, { nodes: [{id:'g', label:'设备组', data:{kind:'aggregate'}}],
    edges: [{id:'ag', source:'a', target:'g'}] });
  assert.deepEqual(view.nodes.map(n => n.kind), ['anchor','entity','entity','group']);
  assert.equal(view.nodes[0].style.fill, a.style.fill);
  assert.equal(view.nodes[1].entity.type, '设备');
  assert.equal(formatCanvasNodeLabel(view.nodes[1]), '设备乙');
  assert.equal(formatCanvasNodeLabel(view.nodes[1], true), '设备：设备乙');
  assert.deepEqual(view.edges[0], {...data.edges[0], kind:'relation'});
  assert.equal(view.edges[2].kind, 'membership');
});

test('选中、深度、类别筛选和悬停作用于同一批节点与边，取消选中恢复', () => {
  const tree = new Set(['ab', 'bc']);
  assert.deepEqual(selectionStates(data,'a','b',data,tree,['设备']), {
    a:['selected'], b:['highlighted'], c:['muted'], ab:['related'], bc:['muted'],
  });
  assert.deepEqual(selectionStates(data,'a',null,{ nodes:[a,b], edges:[] },new Set(['ab']),[]), {
    a:['selected'], b:['related'], c:['muted'], ab:['related'], bc:['muted'],
  });
  assert.deepEqual(selectionStates(data,null,null,data,undefined,[]), {a:[],b:[],c:[],ab:[],bc:[]});
});

test('关联实体按类型归组，组内保留现有顺序', () => {
  const unclassified = { id: 'd', label: '其他实体' };
  const anotherDevice = { id: 'e', label: '设备甲', category: b.category };
  const nodes = [b, a, unclassified, anotherDevice];
  const groups = groupRelatedEntities(nodes, node => node.category);
  assert.equal(groups.length, 3);
  assert.deepEqual(new Map(groups).get(b.category), [b, anotherDevice]);
  assert.deepEqual(new Map(groups).get('其他'), [unclassified]);
  assert.deepEqual(groupRelatedEntities(nodes, node => node.category, false), [...groups].reverse());
});

test('多层聚合只绘制成员路径，保留跨来源直连和双向关系高亮', () => {
  const nodes = [a, b, c, {id:'folder', kind:'group'}, {id:'status', kind:'group'}];
  const memberships = [['a','folder'], ['folder','status'], ['status','b']].map(([source, target]) =>
    ({ id: source + target, source, target, kind: 'membership' }));
  const relations = [...data.edges, {id:'ba', source:'a', target:'b'}].map(edge => ({...edge, kind:'relation'}));
  const {edges, routedRelations} = routeGroupRelations(nodes, [...memberships, ...relations]);
  assert.deepEqual(edges, [...memberships, relations[1]]);
  assert.deepEqual(routedRelations.map(edge => edge.id), ['ab','ba']);
  const states = selectionStates({nodes,edges}, 'b', null, data, new Set(['ab']), [], routedRelations);
  assert.deepEqual(states.b, ['selected']);
  for (const id of ['folder', 'status', ...memberships.map(edge => edge.id)]) {
    assert.deepEqual(states[id], ['related']);
  }
  assert.deepEqual(routeGroupRelations(nodes, relations).edges, relations);
});
