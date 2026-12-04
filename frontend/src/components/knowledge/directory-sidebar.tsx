import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';

const minimumWidth = 230;
const maximumWidth = 640;
const defaultWidth = 290;
const widthKey = 'knowledge-directory-width';

function loadWidth() {
  try {
    const width = Number(localStorage.getItem(widthKey));
    return width >= minimumWidth && width <= maximumWidth ? width : defaultWidth;
  } catch {
    return defaultWidth;
  }
}

export function DirectorySidebar({ hasRight, children }: { hasRight: boolean; children: ReactNode }) {
  const sidebarId = useId();
  const column = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number; start: number; width: number } | null>(null);
  const [preferred, setPreferred] = useState(loadWidth);
  const [limit, setLimit] = useState(maximumWidth);
  const [dragging, setDragging] = useState(false);
  const clamp = (width: number) => Math.round(Math.min(limit, Math.max(minimumWidth, width)));
  const width = clamp(preferred);

  useLayoutEffect(() => {
    const layout = column.current?.parentElement;
    if (!layout) return;
    const measure = () => {
      const total = layout.clientWidth;
      // Wide folder views also reserve a right-hand column, even without a related panel.
      const reserved = hasRight || window.matchMedia('(min-width: 1100px)').matches ? 640 : 320;
      setLimit(Math.min(maximumWidth, Math.max(minimumWidth, total - reserved)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    return () => observer.disconnect();
  }, [hasRight]);

  function save(next: number) {
    setPreferred(next);
    try { localStorage.setItem(widthKey, String(next)); } catch { /* Keep the width for this visit. */ }
  }

  return <div ref={column} className="knowledge-directory-column" data-resizing={dragging}
    style={{ '--knowledge-directory-width': `${width}px` } as CSSProperties}>
    <aside id={sidebarId} className="sidebar left" aria-label="知识目录">{children}</aside>
    <div className="knowledge-directory-resizer" role="separator" tabIndex={0} aria-label="目录侧栏宽度"
      aria-controls={sidebarId} aria-orientation="vertical" aria-valuemin={minimumWidth} aria-valuemax={limit} aria-valuenow={width}
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, x: event.clientX, start: width, width };
        setDragging(true);
      }}
      onPointerMove={event => {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId) return;
        active.width = clamp(active.start + event.clientX - active.x);
        setPreferred(active.width);
      }}
      onLostPointerCapture={event => {
        const active = drag.current;
        if (!active || active.pointer !== event.pointerId) return;
        drag.current = null;
        setDragging(false);
        if (active.width !== active.start) save(active.width);
      }}
      onKeyDown={event => {
        let next: number;
        switch (event.key) {
          case 'ArrowLeft': next = width - 16; break;
          case 'ArrowRight': next = width + 16; break;
          case 'Home': next = minimumWidth; break;
          case 'End': next = limit; break;
          default: return;
        }
        event.preventDefault();
        save(clamp(next));
      }}
    />
  </div>;
}
