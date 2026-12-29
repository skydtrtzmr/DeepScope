import { useQuery } from '@tanstack/react-query';
import { wikiLabel } from '@/lib/wiki-label';
import { Article, stripTitle } from './knowledge-article';
import { pageQuery, useKnowledgeLinks } from './util';

export default function LinkPreview({ domain, pageId }: { domain: string; pageId: string }) {
  const { data, isError } = useQuery({ ...pageQuery(domain, false, pageId), retry: false });
  const { link, attachmentPrefix } = useKnowledgeLinks(domain, data?.folder_id);
  if (!data) return <p>{isError ? '无法加载文档预览' : '正在加载预览…'}</p>;

  const title = data.title || pageId;
  const source = stripTitle(data.body_md ?? '', title);
  return <>
    <strong>{wikiLabel(title)}</strong>
    {source.trim() ? <div className="knowledge-article">
      <Article source={source} domain={domain} link={link} attachmentPrefix={attachmentPrefix} preview />
    </div> : <p>这篇文档暂无正文。</p>}
  </>;
}
