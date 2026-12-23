import type { CSSProperties, ReactNode } from 'react';
import { useSidebarWidth } from './use-sidebar-width';

export function RelatedSidebar({ children }: { children: ReactNode }) {
  const { id, hostRef, width, dragging, separator } = useSidebarWidth('right');
  return <aside ref={hostRef} id={id} className="sidebar right" data-resizing={dragging}
    style={{ '--knowledge-related-width': `${width}px` } as CSSProperties}>
    <div {...separator} className="knowledge-related-resizer" aria-label="关联侧栏宽度" />
    {children}
  </aside>;
}
