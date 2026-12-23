import type { NodeLabelInfo, ViewNode } from '@/types/graph-view';
import { wikiLabel } from './wiki-label.ts';

function legacyGroupValue(label: string) {
  return label.replace(/(?:（\d+）|\s*·\s*\d+)$/, '').trim();
}

export function nodeLabelInfo(node: ViewNode): NodeLabelInfo | undefined {
  if (node.labelInfo) return node.labelInfo;
  if (node.kind === 'group') return { role: 'subject-group', subject: legacyGroupValue(node.label), value: legacyGroupValue(node.label) };
  if (node.entity?.typeLabel) return { role: 'entity', subject: node.entity.typeLabel, value: node.label };
  return { role: 'entity', value: node.label };
}

export function formatNodeLabel(node: ViewNode, showSubject = false) {
  const info = nodeLabelInfo(node);
  if (!info) return wikiLabel(node.label);
  if (info.role === 'subject-group') return wikiLabel(info.subject);
  if (info.role === 'dimension-group') {
    const dimension = info.dimensionLabel ?? info.dimension;
    const detail = `${dimension}：${info.value}`;
    return wikiLabel(info.subject ? `${info.subject} / ${detail}` : detail);
  }
  return wikiLabel(showSubject && info.subject ? `${info.subject}：${info.value}` : info.value);
}

// Keep the primary caption independent of the smaller dimension line.
export function formatCanvasNodeLabel(node: ViewNode, showSubject = false) {
  const info = nodeLabelInfo(node);
  if (info?.role === 'dimension-group') return wikiLabel(info.subject ?? '');
  return formatNodeLabel(node, showSubject);
}

export function formatCanvasDimension(node: ViewNode) {
  const info = node.labelInfo;
  const hint = info?.role === 'dimension-group'
    ? { field: info.dimensionLabel ?? info.dimension, value: info.value }
    : node.dimensionHint;
  return hint ? `[${wikiLabel(hint.field)}] ${wikiLabel(hint.value)}` : '';
}

export function nodeValueLabel(node: ViewNode) {
  const info = nodeLabelInfo(node);
  if (!info) return wikiLabel(node.label);
  return wikiLabel(info.role === 'subject-group' ? info.subject : info.value);
}

export function nodeCategoryLabel(node: ViewNode) {
  const info = nodeLabelInfo(node);
  if (!info) return undefined;
  if (info.role === 'dimension-group') return `按${info.dimensionLabel ?? info.dimension}分类`;
  if (info.role === 'subject-group') return '下级分类';
  return info.subject && wikiLabel(info.subject);
}
