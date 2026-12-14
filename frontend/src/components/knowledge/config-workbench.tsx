import { defaultBase } from '@/lib/app-config';
import { useQuery } from '@tanstack/react-query';
import { configAddress, read } from './util';

const subjectUrl = defaultBase + '/api/knowledge/config/subjects';
const sections = [
  { id: 'aggregation', title: '聚合字段' },
  { id: 'properties', title: '属性展示字段' },
] as const;
const linkStyle = 'text-primary underline-offset-4 hover:underline focus-visible:underline';
const panelStyle = 'rounded-lg border bg-card text-card-foreground';

type Section = (typeof sections)[number]['id'];
type Sort = { field: string; order: 'asc' | 'desc' };
type SubjectList = {
  domains: { id: string; title: string; published: boolean }[];
  domain: string | null;
  subjects: {
    folder: string;
    configured: boolean;
    sort: Sort | null;
    aggregation_count: number;
    properties_count: number;
  }[];
};
type SubjectDetail = {
  subject: {
    id: string | null;
    domain: string;
    domain_title: string;
    folder: string;
    sort: Sort | null;
    aggregation_order: string[] | null;
  };
  items: { section: Section; field: string }[];
  effective: Record<Section, { folder: string | null; fields: string[] }> & {
    sort: Sort & { folder: string | null };
  };
};

function folderName(folder: string) {
  return folder === '/' ? '根目录（域默认）' : folder;
}

function sortLabel(sort: Sort) {
  return `${sort.field} · ${sort.order === 'desc' ? '降序' : '升序'}`;
}

function Subjects({ domain }: { domain: string | null }) {
  const query = useQuery({
    queryKey: ['config-workbench', 'subjects', domain],
    queryFn: ({ signal }) => read<SubjectList>(domain === null ? subjectUrl
      : `${subjectUrl}?${new URLSearchParams({ domain })}`, signal),
  });
  if (query.isError) return <p role="alert">{query.error.message}</p>;
  if (!query.data) return <p role="status">正在读取主体…</p>;
  const { domains, domain: selected, subjects } = query.data;
  if (selected === null) return <p>暂无可查看的业务域。</p>;

  return <>
    <label className="mb-5 flex flex-wrap items-center gap-3 text-sm">
      业务域
      <select className="min-h-9 max-w-full rounded-md border bg-background px-3" value={selected}
        onChange={event => window.location.assign(configAddress(event.target.value))}>
        {domains.map(item => <option key={item.id} value={item.id}>
          {item.title === item.id ? item.id : `${item.title}（${item.id}）`}{item.published ? '' : ' · 未发布'}
        </option>)}
      </select>
    </label>
    <div className={`${panelStyle} overflow-x-auto`}>
      <table className="w-full min-w-[34rem] text-left text-sm">
        <thead className="border-b bg-muted/50 text-muted-foreground">
          <tr><th className="p-3">目录主体</th><th className="p-3">排序</th><th className="p-3">聚合字段</th><th className="p-3">属性字段</th></tr>
        </thead>
        <tbody className="divide-y">
          {subjects.map(subject => <tr key={subject.folder}>
            <th scope="row" className="p-3 font-medium">
              <a className={linkStyle} href={configAddress(selected, subject.folder)}>{folderName(subject.folder)}</a>
              {!subject.configured && <span className="ml-2 text-muted-foreground">使用默认设置</span>}
            </th>
            <td className="p-3">{subject.sort ? sortLabel(subject.sort) : '按继承规则'}</td>
            <td className="p-3 tabular-nums">{subject.aggregation_count}</td>
            <td className="p-3 tabular-nums">{subject.properties_count}</td>
          </tr>)}
        </tbody>
      </table>
    </div>
  </>;
}

function Subject({ domain, folder }: { domain: string; folder: string }) {
  const query = useQuery({
    queryKey: ['config-workbench', 'subject', domain, folder],
    queryFn: ({ signal }) => read<SubjectDetail>(`${subjectUrl}/detail?${new URLSearchParams({ domain, folder })}`, signal),
  });
  if (query.isError) return <p role="alert">{query.error.message}</p>;
  if (!query.data) return <p role="status">正在读取主体配置…</p>;
  const { subject, items, effective } = query.data;
  const sortSource = effective.sort.folder;
  const order = subject.aggregation_order;

  return <div className="space-y-5">
    <section className={`${panelStyle} p-5`}>
      <h2 className="mb-4 text-lg font-semibold">{folderName(subject.folder)}</h2>
      <dl className="grid gap-x-8 gap-y-4 text-sm sm:grid-cols-2">
        <div><dt className="text-muted-foreground">业务域</dt><dd>{subject.domain_title === subject.domain
          ? subject.domain : `${subject.domain_title}（${subject.domain}）`}</dd></div>
        <div><dt className="text-muted-foreground">主体 ID</dt><dd className="break-all">{subject.id ?? '未单独配置'}</dd></div>
        <div>
          <dt className="text-muted-foreground">排序</dt>
          <dd>{subject.sort ? sortLabel(subject.sort) : sortLabel(effective.sort)}</dd>
          {!subject.sort && <dd className="text-muted-foreground">{sortSource === null ? '系统默认' : `继承自 ${folderName(sortSource)}`}</dd>}
        </div>
        <div><dt className="text-muted-foreground">目录聚合顺序</dt><dd>{order === null ? '未设置' : order.join(' → ') || '不分组'}</dd></div>
      </dl>
    </section>
    {sections.map(({ id, title }) => {
      const local = items.filter(item => item.section === id).map(item => item.field);
      const source = effective[id].folder;
      const fields = local.length ? local : effective[id].fields;
      return <section key={id} className={`${panelStyle} overflow-hidden`}>
        <div className="px-5 py-3">
          <h2 className="font-semibold">{title}</h2>
          {!local.length && <p className="mt-1 text-sm text-muted-foreground">{source === null
            ? (id === 'properties' ? '默认显示全部属性' : '未配置聚合字段')
            : `继承自 ${folderName(source)}`}</p>}
        </div>
        {fields.length > 0 && <table aria-label={title} className="w-full border-t text-left text-sm">
          <thead className="bg-muted/50 text-muted-foreground"><tr><th className="w-20 px-5 py-2">顺序</th><th className="px-5 py-2">字段</th></tr></thead>
          <tbody className="divide-y">{fields.map((field, index) => <tr key={field}>
            <td className="px-5 py-2 tabular-nums">{index + 1}</td><td className="break-all px-5 py-2">{field}</td>
          </tr>)}</tbody>
        </table>}
      </section>;
    })}
  </div>;
}

export function ConfigWorkbench() {
  const params = new URLSearchParams(window.location.search);
  const domain = params.get('domain');
  const folder = params.get('folder');
  const detail = domain !== null && folder !== null;
  return <main className="mx-auto max-w-5xl px-4 py-6 sm:px-8">
    <nav aria-label="配置工作台导航" className="mb-4 flex gap-4 text-sm">
      <a className={linkStyle} href="?knowledge=">知识库</a>
      {detail && <a className={linkStyle} href={configAddress(domain)}>返回主体列表</a>}
    </nav>
    <h1 className="mb-5 text-2xl font-semibold">配置工作台</h1>
    {detail ? <Subject domain={domain} folder={folder} /> : <Subjects domain={domain} />}
  </main>;
}
