import type { CSSProperties, ReactNode } from 'react';
import { useSidebarWidth } from './use-sidebar-width';

export function DirectorySidebar({ hasRight, children }: { hasRight: boolean; children: ReactNode }) {
  const { id, hostRef, width, dragging, separator } = useSidebarWidth('left', hasRight);
  return <div ref={hostRef} className="knowledge-directory-column" data-resizing={dragging}
    style={{ '--knowledge-directory-width': `${width}px` } as CSSProperties}>
    <aside id={id} className="sidebar left" aria-label="知识目录">{children}</aside>
    <div {...separator} className="knowledge-directory-resizer" aria-label="目录侧栏宽度" />
  </div>;
}
