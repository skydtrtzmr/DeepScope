import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entityColor, folderColors, folderLabel, graphColorKeys } from '../src/lib/graph-color.ts';

test('环保溯源下的 14 个目录各有独立颜色，图例使用目录标题', () => {
  const paths = 'CCGL CLYY GBJL GD GS HK HT HTMX HTZH HTZHMX JS KH LZ YJ'.split(' ').map(id => '/HBSY/' + id);
  const roots = ['/HBSY', '/RY', '/Assets', '/XM', '/WD', '/RW'];
  const colors = folderColors(roots, [...roots, ...paths, '/RY/JXR', '/RY/JXR/JXX']);
  const fills = paths.map(folderPath => entityColor({ type: '/HBSY', folderPath }, colors));
  assert.equal(new Set([...fills, colors.get('/HBSY')]).size, 15);
  const titles = new Map([['/HBSY', '环保溯源'], ['/HBSY/CCGL', '车船管理']]);
  assert.equal(folderLabel(paths[0], titles), '环保溯源 / 车船管理');
  assert.notEqual(colors.get('/RY/JXR'), colors.get('/RY/JXR/JXX'));
});

test('多级目录独立配色，展开和加载更多后仍按原主体筛选', () => {
  const colors = new Map([['/sales', '#3498db']]);
  const nodes = ['/sales', '/sales/订单', '/sales/客户', '/sales/客户/重点客户'].map(folderPath => ({
    entity: { type: '/sales', typeLabel: '销售', folderPath }
  }));
  const { subjects, legend } = graphColorKeys([...nodes, {}, nodes[2]], colors);
  assert.deepEqual([...subjects], [['销售', '#3498db']]);
  assert.equal(legend.get('销售'), '#3498db');
  assert.equal(new Set(legend.values()).size, 4);
  assert.equal(legend.get('销售 / 客户/重点客户'), entityColor(nodes[3].entity, colors));
  assert.deepEqual(graphColorKeys([...nodes].reverse(), colors).legend, legend);
  assert.equal(entityColor({ type: '/sales' }, colors), '#3498db');
  assert.equal(entityColor({ folderPath: 'sales/客户/' }, colors), legend.get('销售 / 客户'));
  assert.notEqual(entityColor({ folderPath: '/other/客户' }, colors), legend.get('销售 / 客户'));
});
