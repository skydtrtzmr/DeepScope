import { wikiLabel } from '@/lib/wiki-label';
import { useId, useState } from 'react';
import { ChevronRight, FileText, Folder, Layers } from 'lucide-react';
import { address, classificationAddress, Link, useChildren, useFolderTitle, type DimensionPath } from './util';
import { useAggregation, useDirectoryVisibility } from './aggregation-preferences';

function FolderBreadcrumb({ domain, id, current }: { domain: string; id: string; current: boolean }) {
  const title = useFolderTitle(domain, id);
  return <span className="breadcrumb-seg">
    <ChevronRight size={13} />
    <Link domain={domain} to={address(domain, id, true)} aria-current={current ? 'page' : undefined}>{wikiLabel(title)}</Link>
  </span>;
}

export function FolderListing({ domain, folderId }: { domain: string; folderId: string }) {
  const { order, query } = useAggregation(domain, folderId);
  const segments = folderId.split('/').filter(Boolean);

  return (
    <div className="folder-listing">
      {segments.length > 0 && (
        <nav className="breadcrumb" aria-label="面包屑">
          <Link domain={domain} to={address(domain, '/', true)}>首页</Link>
          {segments.map((_, i) => {
            const id = '/' + segments.slice(0, i + 1).join('/');
            return <FolderBreadcrumb key={id} domain={domain} id={id} current={i === segments.length - 1} />;
          })}
        </nav>
      )}

      {!query.isPending && <FolderContents domain={domain} folderId={folderId} order={order} path={[]} />}
    </div>
  );
}

export function ClassificationContents({ domain, folderId, path, matchFirstAny = false, sourceNode = '' }: {
  domain: string; folderId: string; path: DimensionPath; matchFirstAny?: boolean; sourceNode?: string;
}) {
  const { order, query } = useAggregation(domain, folderId);
  if (query.isPending) return <p>正在读取分类…</p>;
  return <div className="folder-listing">
    <FolderContents {...{ domain, folderId, order, path, matchFirstAny, sourceNode }} />
  </div>;
}

function FolderContents({ domain, folderId, order, path, matchFirstAny = false, sourceNode = '' }: {
  domain: string; folderId: string; order: string[]; path: DimensionPath; matchFirstAny?: boolean; sourceNode?: string;
}) {
  const children = useChildren(domain, folderId, order, [], true, path, matchFirstAny, sourceNode);
  const { hiddenFolders } = useDirectoryVisibility();
  const first = children.data?.pages[0];
  const pages = children.data?.pages.flatMap(batch => batch.pages) ?? [];
  const field = order.find(key => !path.some(([used]) => used === key));
  if (children.error) return <p role="alert">{children.error.message}</p>;
  if (!first || !hiddenFolders) return <p>正在读取目录…</p>;
  const subfolders = first.folders.filter(folder => !hiddenFolders.has(folder.id));
  return <>
    {subfolders.length > 0 && <section className="folder-group">
      <h3 className="folder-group-title">子目录</h3>
      <div className="subfolder-list">{subfolders.map(folder => <Link key={folder.id} domain={domain}
        to={address(domain, folder.id, true)} className="subfolder-link"><Folder size={14} />{wikiLabel(folder.title)}</Link>)}</div>
    </section>}
    {field && first.groups?.map(group => {
      const next: DimensionPath = [...path, [field, group.value]];
      return <ClassificationCard key={classificationAddress(domain, folderId, next, matchFirstAny, sourceNode)} {...{ domain, folderId, order, matchFirstAny, sourceNode }} path={next} count={group.count} />;
    })}
    {pages.length > 0 && <section className="page-list">
      <ul className="page-list-ul">{pages.map(page => <li key={page.id} className="page-item">
        <Link domain={domain} to={address(domain, page.id)} className="page-item-title">
          <FileText size={15} aria-hidden="true" /><span>{wikiLabel(page.title)}</span>
        </Link>
        {page.date && <time className="page-date">{page.date}</time>}
      </li>)}</ul>
      {children.hasNextPage && <button type="button" className="dir-load-more" disabled={children.isFetchingNextPage}
        onClick={() => children.fetchNextPage()}>加载更多</button>}
    </section>}
    {!subfolders.length && !first.groups?.length && !pages.length && <p className="page-list-empty">此目录暂无文档。</p>}
  </>;
}

function ClassificationCard({ domain, folderId, order, path, count, matchFirstAny, sourceNode }: {
  domain: string; folderId: string; order: string[]; path: DimensionPath; count: number; matchFirstAny: boolean; sourceNode: string;
}) {
  const [open, setOpen] = useState(false);
  const [field, value] = path[path.length - 1];
  const label = wikiLabel(value);
  const contentsId = useId();
  return <div className="folder-classification">
    <div className="classification-row">
      <button type="button" className="classification-toggle" aria-label={(open ? '收起 ' : '展开 ') + label}
        aria-expanded={open} aria-controls={contentsId} onClick={() => setOpen(!open)}>
        <ChevronRight className={open ? 'classification-chevron is-open' : 'classification-chevron'} size={15} aria-hidden="true" />
      </button>
      <Link className="classification-link" domain={domain} to={classificationAddress(domain, folderId, path, matchFirstAny, sourceNode)}>
        <Layers className="classification-icon" size={16} aria-hidden="true" />
        <span className="classification-value">{label}</span>
        <span className="dir-group-count" aria-label={count + ' 个条目'}>{count}</span>
        <span className="classification-field">{field}</span>
      </Link>
    </div>
    <div id={contentsId} className="folder-classification-body" hidden={!open}>
      {open && <FolderContents {...{ domain, folderId, order, path, matchFirstAny, sourceNode }} />}
    </div>
  </div>;
}
