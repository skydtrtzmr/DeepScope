import type { Projection, ViewNode } from '@/types/graph-view';

export function nodeName(node: ViewNode) {
  return node.kind === 'group' ? node.label.replace(/(?:（\d+）|\s*·\s*\d+)$/, '').trim() : node.label;
}

export function GraphMembers({ view, node, select }: { view: Projection; node: ViewNode; select: (id: string) => void }) {
  const children = new Set(view.edges.filter(e => e.kind === 'membership' && e.source === node.id).map(e => e.target));
  const members = view.nodes.filter(n => children.has(n.id));
  if (!members.length) return null;
  return <div className="scope-peer-list">{['group', 'entity'].map(kind => {
    const rows = members.filter(n => n.kind === kind);
    if (!rows.length) return null;
    const names = rows.map(nodeName);
    const prefix = kind === 'group' && names[0].includes('：') ? names[0].split('：')[0] + '：' : '';
    const common = prefix && names.every(name => name.startsWith(prefix)) ? prefix : '';
    const heading = common ? '按' + common.slice(0, -1).split(' / ').pop() + '分类' : kind === 'group' ? '下级分类' : '包含的实体';
    return <section key={kind}><h3>{heading} <small>{rows.length}</small></h3>
      {rows.map(n => <button key={n.id} onClick={() => select(n.id)}><span>{nodeName(n).slice(common.length)}</span>{kind === 'group' && <small>{n.count}</small>}</button>)}
    </section>;
  })}</div>;
}
