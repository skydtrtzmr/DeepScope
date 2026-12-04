import { Fragment, useRef, type ReactNode } from 'react';
import { exportedAnchor } from './exported-anchor';
import { knowledgePageTarget, Link, localAttachmentDownload, PageTitleLink } from './util';

// Frontmatter property list under the page title (Quartz note-properties panel).
// Wiki links inside values reuse the page link resolver; tags open the search overlay as `#tag`.
// With a configured properties chain only those fields are shown, in chain order.
export function NoteProperties({ frontmatter, displayFields, domain, link, attachmentPrefix, onSearchTag, preview = false, initiallyOpen = false }: {
  frontmatter: Record<string, unknown> | undefined;
  displayFields?: string[] | null;
  domain: string;
  link: (href: string) => string;
  attachmentPrefix?: string | null;
  onSearchTag?: (tag: string) => void;
  preview?: boolean;
  initiallyOpen?: boolean;
}) {
  const panel = useRef<HTMLDetailsElement>(null);
  const fields = frontmatter ?? {};
  const rows = (displayFields
    ? displayFields.filter(field => field in fields).map(field => [field, fields[field]] as [string, unknown])
    : Object.entries(fields)).filter(([field]) => field !== 'title');
  if (rows.length === 0) return null;

  const renderText = (text: string): ReactNode => {
    const anchor = exportedAnchor(text);
    if (anchor) {
      if (preview) return anchor.label;
      const downloadUrl = anchor.download !== undefined
        ? localAttachmentDownload(anchor.href, attachmentPrefix, anchor.download) : undefined;
      return <Link domain={domain} to={downloadUrl ?? link(anchor.href)} download={anchor.download}>{anchor.label}</Link>;
    }
    const parts: ReactNode[] = [];
    let last = 0;
    for (const match of text.matchAll(/\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]/g)) {
      if (match.index! > last) parts.push(text.slice(last, match.index));
      const href = match[1].trim();
      const alias = match[2]?.trim();
      const explicitTarget = knowledgePageTarget(href);
      const to = explicitTarget ? href : link(href);
      const target = explicitTarget ?? knowledgePageTarget(to);
      const label = alias || href;
      parts.push(target && !alias
        ? <PageTitleLink key={match.index} {...target} to={to} label={label} readOnly={preview} />
        : preview ? label : <Link key={match.index} domain={target?.domain ?? domain} to={to}>{label}</Link>);
      last = match.index! + match[0].length;
    }
    parts.push(text.slice(last));
    return parts;
  };

  const renderValue = (key: string, value: unknown): ReactNode => {
    if (value == null) return <span className="note-properties-empty">—</span>;
    if (typeof value === 'boolean') return <input type="checkbox" checked={value} readOnly disabled={preview} />;
    if (typeof value === 'number') return <code className="note-properties-number">{value}</code>;
    if (Array.isArray(value)) {
      if (key === 'tags') return <span className="note-properties-tags">{value.filter(tag => typeof tag === 'string').map((tag, i) => onSearchTag
        ? <button type="button" key={i} className="prop-tag" onClick={() => onSearchTag(tag)}>{tag}</button>
        : <span key={i} className="prop-tag">{tag}</span>)}</span>;
      return value.map((item, i) => (
        <Fragment key={i}>{i > 0 && <span className="note-properties-separator">, </span>}{typeof item === 'string' ? renderText(item) : String(item)}</Fragment>
      ));
    }
    if (typeof value === 'object') return <code>{JSON.stringify(value)}</code>;
    return renderText(String(value));
  };

  return (
    <details
      className="note-properties"
      ref={panel}
      open={preview || initiallyOpen || localStorage.getItem('note-properties-collapsed') !== 'true'}
      onToggle={preview || initiallyOpen ? undefined : () => localStorage.setItem('note-properties-collapsed', String(!panel.current?.open))}
    >
      <summary className="note-properties-header">
        <span>属性</span>
        <span className="note-properties-count">{rows.length}</span>
      </summary>
      <table className="note-properties-table">
        <tbody>
          {rows.map(([key, value]) => (
            <tr key={key} className="note-properties-row">
              <td className="note-properties-key">{key}</td>
              <td className="note-properties-value">{renderValue(key, value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
