import { createElement, memo, useEffect, useRef, useState, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { EChartsOption } from 'echarts';
import type { Root, Parent, PhrasingContent } from 'mdast';
import { attachmentUrl, knowledgePageTarget, Link, PageTitleLink } from './util';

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

// Convert Wiki links in Markdown text nodes, preserving fenced code and inline code.
function wikiLinks() {
  return (tree: Root) => {
    function walk(parent: Parent) {
      for (let i = 0; i < parent.children.length; i++) {
        const node = parent.children[i];
        if (node.type === 'link' || node.type === 'linkReference') continue;
        if ('children' in node) { walk(node); continue; }
        if (node.type !== 'text') continue;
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
const remarkPlugins = [remarkGfm, wikiLinks];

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
  return <figure>{error && <p role="alert">图表配置错误 · {error}</p>}<div hidden={!!error} ref={host} className="knowledge-chart" aria-label="ECharts 图表" /></figure>;
}

// Markdown parsing is the costliest render step: skip it unless the text or link resolution changes.
export const Article = memo(function Article({ source, domain, link, ids, attachmentPrefix, headingPrefix }: {
  source: string; domain: string; link: (href: string) => string; ids: Map<string, string>;
  attachmentPrefix?: string | null; headingPrefix?: string;
}) {
  const heading = (tag: string) => ({ children }: { children?: ReactNode }) => {
    const id = ids.get(textOf(children));
    return createElement(tag, { id: id && (headingPrefix ?? '') + id }, children);
  };
  return <ReactMarkdown remarkPlugins={remarkPlugins} components={{
    h1: heading('h1'), h2: heading('h2'), h3: heading('h3'), h4: heading('h4'),
    a: ({ href = '', children }) => {
      if (headingPrefix && href.startsWith('#')) {
        const hash = `#${headingPrefix}${href.slice(1)}`;
        return <a href={hash} onClick={event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          let id = hash.slice(1);
          try { id = decodeURIComponent(id); } catch { /* Leave malformed fragments as written. */ }
          document.getElementById(id)?.scrollIntoView({ block: 'start' });
        }}>{children}</a>;
      }
      const file = attachmentUrl(href, attachmentPrefix);
      const explicitTarget = !file && knowledgePageTarget(href);
      const to = file || (explicitTarget ? href : link(href));
      const target = !file && (explicitTarget || knowledgePageTarget(to));
      if (target && typeof children === 'string' && children.trim() === target.pageId) {
        return <PageTitleLink {...target} to={to} label={children} />;
      }
      return <Link domain={domain} to={to} download={file ? true : undefined}>{children}</Link>;
    },
    img: ({ node: _node, src, alt, ...props }) =>
      <img {...props} alt={alt ?? ''} src={attachmentUrl(src || '', attachmentPrefix) || src} />,
    pre: ({ node, children }) => {
      const code = node?.children[0];
      if (code?.type === 'element' && code.tagName === 'code' && Array.isArray(code.properties.className) && code.properties.className.includes('language-echarts')) {
        return <Chart source={code.children.map(c => c.type === 'text' ? c.value : '').join('')} />;
      }
      return <pre>{children}</pre>;
    },
  }}>{source}</ReactMarkdown>;
});
