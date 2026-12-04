import type { Projection, ViewNode } from '@/types/graph-view';
import { RelatedNodeList } from '../graph/associated-node--list';
import { getNodeColor } from '@/lib/graph-color';

export function nodeName(node: ViewNode) {
  return node.kind === 'group' ? node.label.replace(/(?:（\d+）|\s*·\s*\d+)$/, '').trim() : node.label;
}

export function GraphMembers({ view, node, select, hover, highlighted, colors }: {
  view: Projection; node: ViewNode; select: (id: string) => void; hover: (id: string | null) => void;
  highlighted: string | null; colors: Map<string, string>;
}) {
  const children = new Set(view.edges.filter(e => e.kind === 'membership' && e.source === node.id).map(e => e.target));
  const members = view.nodes.filter(n => children.has(n.id));
  if (!members.length) return null;
  const nodes = members.map(member => {
    const name = nodeName(member);
    const type = member.entity?.type;
    const separator = member.kind === 'group' ? name.indexOf('：') : -1;
    const label = separator < 0 ? name : name.slice(separator + 1);
    const category = member.kind === 'group'
      ? separator < 0 ? '下级分类' : '按' + name.slice(0, separator).split(' / ').pop() + '分类'
      : member.entity?.typeLabel;
    return { id: member.id, label, category, depth: 1, style: { fill: type ? colors.get(type) ?? getNodeColor(type) : getNodeColor(label) },
      description: member.count == null ? undefined : `${member.count} 个实体` };
  });
  return <RelatedNodeList title={members.every(member => member.kind === 'group') ? '下级分类' : '包含的实体'} showDepth={false}
    relatedNodes={nodes} selectedNodeId={node.id} highlightedNodeId={highlighted} selectNode={select} highlightNode={hover}
    categoryFilter={[]} categoryOptions={[]} categoryColorMap={colors} />;
}
