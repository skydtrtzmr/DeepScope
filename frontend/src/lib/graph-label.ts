import type { NodeLabelInfo, ViewNode } from '@/types/graph-view';

function legacyGroupValue(label: string) {
  return label.replace(/(?:（\d+）|\s*·\s*\d+)$/, '').trim();
}

export function nodeLabelInfo(node: ViewNode): NodeLabelInfo | undefined {
  if (node.labelInfo) return node.labelInfo;
  if (node.kind === 'group') return { role: 'subject-group', subject: legacyGroupValue(node.label), value: legacyGroupValue(node.label) };
  if (node.entity?.typeLabel) return { role: 'entity', subject: node.entity.typeLabel, value: node.label };
  return { role: 'entity', value: node.label };
}

export function formatNodeLabel(node: ViewNode, showSubject = true) {
  const info = nodeLabelInfo(node);
  if (!info) return node.label;
  if (info.role === 'subject-group') return info.subject;
  if (info.role === 'dimension-group') {
    const dimension = info.dimensionLabel ?? info.dimension;
    const detail = `${dimension}：${info.value}`;
    return info.subject ? `${info.subject} · ${detail}` : detail;
  }
  return showSubject && info.subject ? `${info.subject} · ${info.value}` : info.value;
}

/** Canvas labels keep the subject on its own line and keep dimension/value
 * adjacent. The square marker gives the dimension a compact visual role
 * without placing a badge far away from the label. */
export function formatCanvasNodeLabel(node: ViewNode, showSubject = true) {
  const info = nodeLabelInfo(node);
  if (info?.role === 'dimension-group') {
    const dimension = info.dimensionLabel ?? info.dimension;
    const detail = `[${dimension}] ${info.value}`;
    return info.subject ? `${info.subject}\n${detail}` : detail;
  }
  return formatNodeLabel(node, showSubject);
}

export function nodeValueLabel(node: ViewNode) {
  const info = nodeLabelInfo(node);
  if (!info) return node.label;
  return info.role === 'subject-group' ? info.subject : info.value;
}

export function nodeCategoryLabel(node: ViewNode) {
  const info = nodeLabelInfo(node);
  if (!info) return undefined;
  if (info.role === 'dimension-group') return `按${info.dimensionLabel ?? info.dimension}分类`;
  if (info.role === 'subject-group') return '下级分类';
  return info.subject;
}
