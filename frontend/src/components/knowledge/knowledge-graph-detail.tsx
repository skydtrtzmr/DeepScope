import type { ReactNode } from 'react';
import { getNodeColor } from '@/lib/graph-color';
import type { ViewNode } from '@/types/graph-view';
import { nodeName } from './graph-members';
import { NoteProperties } from './note-properties';
import { useKnowledgeLinks, type Body } from './util';

export function KnowledgeGraphDetail({ node, domain, page, color, directNeighborCount, actions, close, error }: {
  node: ViewNode; domain: string; page?: Body; color?: string; directNeighborCount?: number | string;
  actions?: ReactNode; close: () => void; error?: Error | null;
}) {
  const { link } = useKnowledgeLinks(domain, page?.folder_id);
  const group = node.kind === 'group';
  return <div className="knowledge-graph-detail" onClickCapture={event => {
    if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey &&
      event.target instanceof Element && event.target.closest('a[href^="?"]')) close();
  }}>
    <h3>
      {group ? <span className="local-graph-dot local-graph-group-marker" aria-hidden="true" />
        : <span className="local-graph-dot" style={{ backgroundColor: color ?? getNodeColor(node.entity?.type) }} aria-hidden="true" />}
      <span>{nodeName(node)}</span>
      {group && <small>{node.count} 个实体</small>}
    </h3>
    {actions}
    {!group && <>
      <dl className="knowledge-graph-meta">
        {node.entity?.typeLabel && <div><dt>类别</dt><dd>{node.entity.typeLabel}</dd></div>}
        <div><dt>ID</dt><dd><code>{node.id}</code></dd></div>
        <div><dt>关联数</dt><dd>{directNeighborCount ?? '…'}</dd></div>
      </dl>
      <NoteProperties key={node.id} frontmatter={page?.frontmatter} displayFields={page?.display_fields} domain={domain} link={link} initiallyOpen />
      {error && <p role="alert">{error.message}</p>}
    </>}
  </div>;
}

export function KnowledgeGraphLegend({ categories, grouped }: { categories: Map<string, string>; grouped: boolean }) {
  if (!categories.size && !grouped) return null;
  return <ul className="local-graph-legend" aria-label="主体图例">
    {[...categories].map(([label, color]) => <li key={`entity:${label}`}><span className="local-graph-dot" style={{ backgroundColor: color }} aria-hidden="true" />{label}</li>)}
    {grouped && <li><span className="local-graph-dot local-graph-group-marker" aria-hidden="true" />聚合分类</li>}
  </ul>;
}
