import type { Projection, ViewNode } from '@/types/graph-view';
import { RelatedNodeList } from '../graph/associated-node--list';
import { getNodeColor } from '@/lib/graph-color';
import { formatNodeLabel, nodeCategoryLabel, nodeValueLabel } from '@/lib/graph-label';

export function nodeName(node: ViewNode) {
  return formatNodeLabel(node);
}

export function GraphMembers({ view, node, select, hover, highlighted, colors }: {
  view: Projection; node: ViewNode; select: (id: string) => void; hover: (id: string | null) => void;
  highlighted: string | null; colors: Map<string, string>;
}) {
  const children = new Set(view.edges.filter(e => e.kind === 'membership' && e.source === node.id).map(e => e.target));
  const members = view.nodes.filter(n => children.has(n.id));
  if (!members.length) return null;
  const nodes = members.map(member => {
    const type = member.entity?.type;
    const label = member.kind === 'group' ? nodeValueLabel(member) : member.label;
    const category = nodeCategoryLabel(member);
    return { id: member.id, label, category, depth: 1, style: { fill: type ? colors.get(type) ?? getNodeColor(type) : getNodeColor(label) },
      description: member.count == null ? undefined : `${member.count} 个实体` };
  });
  return <RelatedNodeList title={members.every(member => member.kind === 'group') ? '下级分类' : '包含的实体'} showDepth={false}
    relatedNodes={nodes} selectedNodeId={node.id} highlightedNodeId={highlighted} selectNode={select} highlightNode={hover}
    categoryFilter={[]} categoryOptions={[]} categoryColorMap={colors} />;
}
