import { test } from 'node:test';
import assert from 'node:assert/strict';
import { projectGraphData, selectionStates } from '../src/lib/graph-presentation.ts';
import { groupRelatedEntities } from '../src/lib/related-nodes.ts';
import { formatCanvasDimension, formatCanvasNodeLabel, formatNodeLabel } from '../src/lib/graph-label.ts';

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
