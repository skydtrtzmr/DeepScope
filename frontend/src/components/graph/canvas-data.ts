import type { GraphData } from '@antv/g6';
import type { DisplaySettings } from '@/types/graph';
import type { Projection } from '@/types/graph-view';
import { getNodeColor } from '@/lib/graph-color';
import { formatCanvasDimension, formatCanvasNodeLabel, nodeLabelInfo } from '@/lib/graph-label';

type Point = { x: number; y: number };
function groupBy<T>(items: T[], key: (item: T) => string | undefined) {
  const groups = new Map<string | undefined, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
}

export function canvasData(view: Projection, positions: Map<string, Point>, center: Point,
  colors: Map<string, string>, states: Record<string, string[]>, layout: 'force' | 'hierarchy',
  display?: Partial<DisplaySettings>, bounds?: { left: number; right: number; top: number; bottom: number }, dark = false, labelSize = 11): GraphData {
  const siblings = groupBy(view.nodes, node => node.parentId);
  const angles = new Map<string, number>();
  for (const family of siblings.values()) {
    family.forEach((node, index) => angles.set(node.id, index * Math.PI * 2 / family.length));
  }
  const nodes = view.nodes.map(node => {
    const group = node.kind === 'group';
    const category = node.entity?.type;
    let position = positions.get(node.id);
    if (!position) {
      const parent = positions.get(node.parentId ?? '') ?? center;
      const angle = angles.get(node.id)!;
      position = node.id === view.rootId ? center : { x: parent.x + Math.cos(angle) * 100, y: parent.y + Math.sin(angle) * 100 };
      if (bounds) {
        // Prefer space around the parent that is still visible at the user's current zoom.
        let best = -Infinity;
        for (const radius of [84, 56, 112]) {
          for (let step = 0; step < 16; step++) {
            const direction = angle + step * Math.PI / 8;
            const x = Math.max(bounds.left, Math.min(bounds.right, parent.x + radius * Math.cos(direction)));
            const y = Math.max(bounds.top, Math.min(bounds.bottom, parent.y + radius * Math.sin(direction)));
            let clearance = 90;
            for (const other of positions.values()) clearance = Math.min(clearance, Math.hypot(x - other.x, y - other.y));
            if (clearance > best) { best = clearance; position = { x, y }; }
          }
        }
      }
      positions.set(node.id, position);
    }
    const size = node.kind === 'anchor' || node.kind === 'scope' ? 36 : 28;
    const labelInfo = nodeLabelInfo(node);
    const groupValue = labelInfo?.role === 'dimension-group' ? labelInfo.value : labelInfo?.value ?? node.label;
    const tier = Math.min(3, Math.max(0, node.depth - 1));
    const groupColor = /(?:^|：)未分类$/.test(groupValue) ? '#64748b' : getNodeColor(groupValue);
    const fill = group ? groupColor + '38' : colors.get(category ?? '') ?? getNodeColor(category);
    const labelText = formatCanvasNodeLabel(node, display?.showCategoryLabel === true || group);
    const dimension = formatCanvasDimension(node);
    const groupLabelStyle = group ? {
      // Keep the graph labels light: emphasis comes from type hierarchy, not a card-like border.
      labelFontWeight: node.subjectGroup ? 700 : 500,
      labelBackground: true,
      labelBackgroundFill: dark ? '#172230' : '#ffffff',
      labelBackgroundOpacity: node.subjectGroup ? 0.76 : 0.64,
      labelBackgroundLineWidth: 0,
      labelPadding: node.subjectGroup ? [1, 3] : [1, 4],
      labelLineHeight: 17,
    } : {};
    return {
      id: node.id, states: states[node.id],
      data: { label: labelText },
      style: { ...position, labelFontWeight: 400, labelWordWrap: true, labelMaxWidth: 180, labelMaxLines: 3, ...groupLabelStyle,
        ...(dimension ? {
          labelMaxLines: 1, labelLineHeight: labelSize + 3,
          badges: [{
            text: dimension, placement: 'bottom' as const, offsetY: labelText ? labelSize + 7 : 3,
            textBaseline: 'top' as const, fontSize: Math.max(10, labelSize - 2), fontWeight: 400,
            fill: dark ? '#b2c2d6' : '#596e84', backgroundFill: dark ? '#172230' : '#ffffff',
            backgroundOpacity: 0.82, backgroundRadius: 3, padding: [1, 3],
            wordWrap: true, wordWrapWidth: 180, maxLines: 2,
          }],
        } : {}),
        size: group ? Math.max(52 - tier * 6, String(node.count ?? 0).length * 10 + 12) : node.style?.radius ?? size,
        ...(group ? { iconText: String(node.count ?? node.memberIds?.length ?? ''), iconFill: dark ? '#eef4fb' : '#23374b', iconFontSize: 15, iconFontWeight: 600 } : {}), fill: node.style?.fill ?? fill,
        stroke: node.style?.stroke ?? (group ? groupColor : '#334155'),
        lineWidth: node.style?.lineWidth ?? (group ? 1.4 : 2), lineDash: group ? [6 - tier, 3] : [],
      },
    };
  });

  // Keep parallel relations visible, including two relations with opposite directions.
  const curves = new Map<string, number>();
  const pairs = groupBy(view.edges, edge => JSON.stringify([edge.source, edge.target].sort()));
  for (const pair of pairs.values()) {
    if (pair.length > 1) pair.forEach((edge, i) => curves.set(edge.id, (i - (pair.length - 1) / 2) * 48));
  }
  const edges = view.edges.map(edge => {
    const offset = curves.get(edge.id);
    const membership = edge.kind === 'membership';
    return { id: edge.id, states: states[edge.id], source: edge.source, target: edge.target,
      type: offset !== undefined ? 'quadratic' : layout === 'hierarchy' ? 'cubic-horizontal' : 'line',
      style: {
        curveOffset: (offset ?? 0) * (edge.source < edge.target ? 1 : -1),
        labelText: display?.showEdgeLabels === false ? '' : edge.label ?? '',
        labelBackground: true, labelFill: dark ? '#e6edf5' : undefined, labelBackgroundFill: dark ? '#172230' : '#ffffff', labelPadding: [2, 4], labelFontSize: 12,
        stroke: edge.style?.stroke ?? (membership ? '#91a7b9' : '#64748b'), lineWidth: edge.style?.lineWidth ?? 1,
        lineDash: membership ? [5, 4] : [], endArrow: display?.showEdgeArrows !== false && !membership,
      },
    };
  });
  return { nodes, edges };
}
