import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';

// Keep the browser-only router and config loader out of the server renderer.
const server = await createServer({
  server: { middlewareMode: true, hmr: false, watch: null },
  optimizeDeps: { noDiscovery: true },
  plugins: [{
    name: 'article-test',
    enforce: 'pre',
    load(id) {
      if (id.endsWith('/lib/app-config.ts')) {
        return 'export let backendUrl = ""; export function setBackendUrl(url) { backendUrl = url; }';
      }
      if (id.endsWith('/components/knowledge/util.tsx')) {
        return 'export const attachmentUrl = () => undefined, knowledgePageTarget = () => undefined, Link = "a", PageTitleLink = "a", htmlAnchorPrefix = "user-content-", localAttachmentDownload = () => undefined, scrollToKnowledgeAnchor = () => false;';
      }
    },
  }],
});
after(() => server.close());
const { Article, stripTitle, buildToc } = await server.ssrLoadModule('/src/components/knowledge/knowledge-article.tsx');

function render(markdown) {
  const source = stripTitle(markdown, '标题');
  return renderToStaticMarkup(createElement(Article, {
    source, domain: 'test', link: href => href, ids: buildToc(source).ids,
  }));
}

test('resolves backend image paths without changing other images or literal text', async () => {
  const config = await server.ssrLoadModule('/src/lib/app-config.ts');
  assert.match(render('![图]($backend_url$/File/42.png)'), /src="\/File\/42.png"/);
  config.setBackendUrl('https://files.example.org/proxy');
  try {
    const html = render('![图]($backend_url$/File/83286/83286.png) ![附件](/FileAssets/a.png) `$backend_url$/File/a.png`');
    assert.ok(html.includes('src="https://files.example.org/proxy/File/83286/83286.png"'));
    assert.ok(html.includes('src="/FileAssets/a.png"'));
    assert.ok(html.includes('<code>$backend_url$/File/a.png</code>'));
  } finally {
    config.setBackendUrl('');
  }
});

test('preserves soft breaks and heading anchors with different line endings', () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    assert.equal(render(['# 标题', '## abc', '甲', '乙'].join(newline)),
      '<h2 id="abc">abc</h2>\n<p>甲<br/>\n乙</p>');
  }
  assert.match(render('- 甲\n  乙'), /<li>甲<br\/>\n乙<\/li>/);
  assert.match(render('> 甲\n> 乙'), /<blockquote>\n<p>甲<br\/>\n乙/);
});

test('keeps explicit breaks, paragraphs and table cells distinct', () => {
  for (const separator of ['  \n', '\\\n', '<br>', '<br />\n']) {
    assert.match(render('甲' + separator + '乙'), /^<p>甲<br\/>\n?乙<\/p>$/);
  }
  assert.equal(render('甲\n\n乙'), '<p>甲</p>\n<p>乙</p>');
  assert.match(render('|列|\n|---|\n|甲<br>乙|'), /<td>甲<br\/>乙<\/td>/);
});

test('leaves literal escapes, fenced code and chart blocks intact', () => {
  assert.equal(render('C:\\notes'), '<p>C:\\notes</p>');
  assert.equal(render('~~~\n甲\n乙\n~~~'), '<pre><code>甲\n乙\n</code></pre>');
  assert.match(render('~~~echarts\n{\n"series": []\n}\n~~~'), /class="knowledge-chart"/);
});
