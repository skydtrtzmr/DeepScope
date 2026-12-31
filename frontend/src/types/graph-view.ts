import type { EdgeStyle, NodeStyle } from './graph';

export interface Entity {
  id: string;
  label: string;
  type: string;
  typeLabel?: string;
  folderPath?: string;
  folderLabel?: string;
  properties: Record<string, string | null | undefined>;
}

export type NodeLabelInfo =
  | { role: 'entity'; subject?: string; value: string }
  | { role: 'subject-group'; subject: string; value: string }
  | { role: 'dimension-group'; subject?: string; dimension: string; dimensionLabel?: string; value: string };

export interface ViewNode {
  id: string; label: string; kind: 'anchor' | 'scope' | 'group' | 'entity';
  style?: NodeStyle; subjectGroup?: boolean;
  labelInfo?: NodeLabelInfo;
  dimensionHint?: { field: string; value: string };
  entity?: Entity; count?: number; shown?: number; expanded?: boolean;
  countScope?: 'total' | 'loaded';
  parentId?: string; depth: number; memberIds?: string[];
}
export interface ViewEdge { id: string; source: string; target: string; kind: 'membership' | 'relation'; label?: string; style?: EdgeStyle }
export interface Projection {
  nodes: ViewNode[]; edges: ViewEdge[]; total: number; rootId: string;
  routedRelations?: (ViewEdge & { path: ViewEdge[] })[];
}

