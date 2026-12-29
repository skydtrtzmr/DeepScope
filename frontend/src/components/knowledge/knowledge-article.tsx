import { createElement, memo, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { backendUrl } from '@/lib/app-config';
import type { EChartsOption } from 'echarts';
import type { Root, Parent, PhrasingContent } from 'mdast';
import { attachmentUrl, htmlAnchorPrefix, knowledgePageTarget, Link, localAttachmentDownload, PageTitleLink, scrollToKnowledgeAnchor } from './util';

export type TocEntry = { depth: number; text: string; id: string };

// Visible text of a Markdown heading line, without inline markers.
function inlineText(line: string): string {
  return line
    .replace(/\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]/g, (_m, url: string, label?: string) => label ?? url)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .trim();
}

// A page title heading is rendered separately, so drop a matching leading Markdown H1,
// exactly as the Quartz page renderer does.
export function stripTitle(source: string, title: string): string {
  source = source.replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    const match = lines[i].match(/^#\s+(.+?)\s*#*\s*$/);
    if (match && inlineText(match[1]) === title.trim()) {
      lines.splice(i, 1);
      return lines.join('\n');
    }
    return source;
  }
  return source;
}

// Table of contents entries plus the heading-text -> anchor-id map used when rendering headings.
export function buildToc(source: string): { entries: TocEntry[]; ids: Map<string, string> } {
  const entries: TocEntry[] = [];
  const ids = new Map<string, string>();
  const used = new Set<string>();
  let fence = false;
  for (const line of source.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) { fence = !fence; continue; }
    if (fence) continue;
    const match = line.match(/^(#{1,4})\s+(.+?)\s*#*\s*$/);
    if (!match) continue;
    const text = inlineText(match[2]);
    if (!text) continue;
    const base = text.toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s+/g, '-') || 'h';
    let id = base;
    let n = 2;
    while (used.has(id)) id = `${base}-${n++}`;
    used.add(id);
    entries.push({ depth: match[1].length, text, id });
    ids.set(text, id);
  }
  return { entries, ids };
}

function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (typeof node === 'object' && 'props' in node) return textOf((node as { props?: { children?: ReactNode } }).props?.children);
  return '';
}

// Process inline text before remarkBreaks converts soft line endings.
function knowledgeInlines() {
  return (tree: Root) => {
    function walk(parent: Parent) {
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i];
        if (node.type === 'link' || node.type === 'linkReference') continue;
        if ('children' in node) { walk(node); continue; }
        if (node.type !== 'text') continue;
        // An explicit HTML break at the end of a line already starts the next line.
        const previous = parent.children[i - 1];
        if (previous?.type === 'html' && /^<br\s*\/?>$/i.test(previous.value)) {
          node.value = node.value.replace(/^\n/, '');
        }
        const parts: PhrasingContent[] = [];
        let end = 0;
        for (const match of node.value.matchAll(/\[\[([^\[\]\n]+)\]\]/g)) {
          const [url, label] = match[1].split('|');
          parts.push({ type: 'text', value: node.value.slice(end, match.index) }, { type: 'link', url: url.trim(), children: [{ type: 'text', value: label || url }] });
          end = match.index! + match[0].length;
        }
        if (parts.length) {
          parts.push({ type: 'text', value: node.value.slice(end) });
          parent.children.splice(i, 1, ...parts);
          i += parts.length - 1;
        }
      }
    }
    walk(tree);
  };
}
const remarkPlugins = [remarkGfm, knowledgeInlines, remarkBreaks];
const htmlSchema = {
  ...defaultSchema,
  clobberPrefix: htmlAnchorPrefix,
  attributes: { ...defaultSchema.attributes, a: [...(defaultSchema.attributes?.a ?? []), 'download'] },
  strip: [...(defaultSchema.strip ?? []), 'style', 'iframe', 'object', 'embed'],
};

function Chart({ source }: { source: string }) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let disposed = false;
    let cleanup = () => {};
    setError('');
    async function draw() {
      const option: EChartsOption & { media?: { option?: EChartsOption }[] } = JSON.parse(source);
      if (!option || typeof option !== 'object' || Array.isArray(option)) throw new Error('配置应为 JSON 对象');
      // A transparent canvas lets the surrounding page or dialog supply the theme background.
      const chartOptions = [option, option.baseOption,
        ...(Array.isArray(option.options) ? option.options : []),
        ...(Array.isArray(option.media) ? option.media.map(entry => entry?.option) : [])];
      for (const chartOption of chartOptions) {
        if (chartOption && typeof chartOption === 'object' && !Array.isArray(chartOption)) chartOption.backgroundColor = 'transparent';
      }
      const echarts = await import('echarts');
      if (disposed || !host.current) return;
      const chart = echarts.init(host.current);
      const observer = new ResizeObserver(() => chart.resize());
      cleanup = () => { observer.disconnect(); chart.dispose(); };
      chart.setOption(option);
      observer.observe(host.current);
    }
    draw().catch(e => { if (!disposed) setError(String(e.message)); });
    return () => { disposed = true; cleanup(); };
  }, [source]);
  return <figure>{error && <p role="alert">图表配置错误：{error}</p>}<div hidden={!!error} ref={host} className="knowledge-chart" aria-label="ECharts 图表" /></figure>;
}

// Markdown parsing is the costliest render step: skip it unless the text or link resolution changes.
export const Article = memo(function Article({ source, domain, link, ids, attachmentPrefix, headingPrefix, preview = false }: {
  source: string; domain: string; link: (href: string) => string; ids?: Map<string, string>;
  attachmentPrefix?: string | null; headingPrefix?: string; preview?: boolean;
}) {
  const heading = (tag: string) => ({ children, id: htmlId }: { children?: ReactNode; id?: string }) => {
    const id = preview ? undefined : htmlId ?? ids?.get(textOf(children));
    return createElement(tag, { id: id && (headingPrefix ?? '') + id }, children);
  };
  return <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={[rehypeRaw, [rehypeSanitize, htmlSchema]]} components={{
    h1: heading('h1'), h2: heading('h2'), h3: heading('h3'), h4: heading('h4'),
    a: ({ node, href, id, download, children }) => {
      if (preview) return <>{children}</>;
      const name = node?.properties.name;
      const anchor = id ?? (typeof name === 'string' ? name : undefined);
      const anchorId = anchor && (headingPrefix ?? '') + anchor;
      if (!href) return anchorId ? <a id={anchorId}>{children}</a> : <>{children}</>;
      if (headingPrefix && href.startsWith('#')) {
        const fragment = href.slice(1);
        return <a id={anchorId} href={`#${headingPrefix}${fragment}`} onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          const article = event.currentTarget.closest('article');
          if (article && scrollToKnowledgeAnchor(article, fragment, headingPrefix)) event.preventDefault();
        }}>{children}</a>;
      }
      const file = attachmentUrl(href, attachmentPrefix);
      const downloadName = download ?? (file ? true : undefined);
      const downloadUrl = downloadName !== undefined && downloadName !== false
        ? localAttachmentDownload(href, attachmentPrefix, downloadName) : undefined;
      const explicitTarget = !file && knowledgePageTarget(href);
      const to = downloadUrl ?? (file || (explicitTarget ? href : link(href)));
      const target = !file && (explicitTarget || knowledgePageTarget(to));
      if (target && typeof children === 'string' && children.trim() === target.pageId) {
        return <PageTitleLink {...target} to={to} label={children} id={anchorId} />;
      }
      return <Link domain={domain} to={to} id={anchorId} download={downloadName}>{children}</Link>;
    },
    img: ({ node: _node, src, alt, ...props }) => {
      const url = src?.startsWith('$backend_url$/')
        ? backendUrl + '/' + src.slice('$backend_url$/'.length).replace(/^\/+/, '')
        : attachmentUrl(src || '', attachmentPrefix) || src;
      return <img {...props} alt={alt ?? ''} src={url} loading={preview ? 'lazy' : props.loading} />;
    },
    table: ({ node: _node, children, ...props }) =>
      <div className="knowledge-table-scroll"><table {...props}>{children}</table></div>,
    pre: ({ node, children }) => {
      const code = node?.children[0];
      if (!preview && code?.type === 'element' && code.tagName === 'code' && Array.isArray(code.properties.className) && code.properties.className.includes('language-echarts')) {
        return <Chart source={code.children.map(c => c.type === 'text' ? c.value : '').join('')} />;
      }
      return <pre>{children}</pre>;
    },
  }}>{source}</ReactMarkdown>;
});
