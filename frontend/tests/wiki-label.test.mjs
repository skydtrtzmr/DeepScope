import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

const alias = '01|国能（浙江）综合能源有限公司|公司';
const value = '[[MAPCompany01|' + alias + ']]';
const server = await createServer({
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  cacheDir: 'node_modules/.vite-wiki-label-test',
  optimizeDeps: { noDiscovery: true },
  plugins: [{
    name: 'classification-fixtures',
    enforce: 'pre',
    load(id) {
      if (id.endsWith('/knowledge/aggregation-preferences.tsx')) return `
        export const useAggregation = () => ({ order: ['所属公司'], query: {} });
        export const useDirectoryVisibility = () => ({ hiddenFolders: new Set() });`;
      if (id.endsWith('/knowledge/util.tsx')) return `
        export const Link = ({ children, to }) => <a href={to}>{children}</a>;
        export const address = (_, id) => id, useFolderTitle = () => '合同';
        export const classificationAddress = (_, folder, path) => encodeURIComponent(path[0][1]);
        export const useChildren = () => ({ data: { pages: [{
          folders: [], groups: [{value: ${JSON.stringify(value)}, count: 103}],
          pages: [{id:'file-1', title:'[[ID0001|名字A]]'}]
        }] } });`;
    },
  }],
});
after(() => server.close());

test('分类卡片和文件名渲染别名，跳转仍使用完整分类值和文件 ID', async () => {
  const { FolderListing } = await server.ssrLoadModule('/src/components/knowledge/folder-listing.tsx');
  const html = renderToStaticMarkup(createElement(FolderListing, { domain: 'test', folderId: '/' }));
  assert.ok(html.includes('class="classification-value">' + alias + '</span>'));
  assert.ok(html.includes('aria-label="展开 ' + alias + '"'));
  assert.ok(html.includes('href="' + encodeURIComponent(value) + '"'));
  assert.match(html, /href="file-1".*<span>名字A<\/span>/);
  assert.ok(!html.includes('[['));
});

test('传给画布的主标签和维度徽标均保留首个分隔符后的全部内容', async () => {
  const { canvasData } = await server.ssrLoadModule('/src/components/graph/canvas-data.ts');
  const group = { id: 'g', kind: 'group', label: value, depth: 1, count: 103,
    labelInfo: { role: 'dimension-group', subject: value, dimension: '所属公司', value } };
  const result = canvasData({ nodes: [group], edges: [], rootId: 'g' }, new Map(),
    { x: 0, y: 0 }, new Map(), {}, 'force');
  assert.equal(result.nodes[0].data.label, alias);
  assert.equal(result.nodes[0].style.badges[0].text, '[所属公司] ' + alias);
});
