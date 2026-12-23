import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

type Side = 'left' | 'right';
const settings = {
  left: { min: 230, max: 640, initial: 290, defaultMin: 280, defaultMax: 340, ratio: .13, key: 'knowledge-directory-width' },
  right: { min: 300, max: 650, initial: 320, defaultMin: 320, defaultMax: 480, ratio: .2, key: 'knowledge-related-width' },
};

export function useSidebarWidth(side: Side, hasRight = true) {
  const config = settings[side];
  const id = useId();
  const host = useRef<HTMLElement | null>(null);
  const drag = useRef<{ pointer: number; x: number; start: number; width: number } | null>(null);
  const [preferred, setPreferred] = useState<number | null>(() => {
    try {
      const saved = Number(localStorage.getItem(config.key));
      return saved >= config.min && saved <= config.max ? saved : null;
    } catch { return null; }
  });
  const [suggested, setSuggested] = useState(config.initial);
  const [limit, setLimit] = useState(config.max);
  const [dragging, setDragging] = useState(false);
  const clamp = (value: number) => Math.round(Math.min(limit, Math.max(config.min, value)));
  const width = clamp(preferred ?? suggested);

  useLayoutEffect(() => {
    const layout = host.current?.parentElement;
    if (!layout) return;
    const opposite = side === 'left' ? '.sidebar.right' : '.knowledge-directory-column';
    const other = layout.querySelector<HTMLElement>(opposite);
    const measure = () => {
      const total = layout.clientWidth;
      const otherWidth = side === 'left' && !hasRight ? 0 : other?.offsetWidth ?? (side === 'left' ? 320 : 290);
      setSuggested(Math.round(Math.min(config.defaultMax, Math.max(config.defaultMin, total * config.ratio))));
      setLimit(Math.min(config.max, Math.max(config.min, total - otherWidth - 600)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(layout);
    if (other) observer.observe(other);
    return () => observer.disconnect();
  }, [side, hasRight, config]);

  function save(next: number) {
    setPreferred(next);
    try { localStorage.setItem(config.key, String(next)); } catch { /* Keep this session's width. */ }
  }

  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || drag.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, x: event.clientX, start: width, width };
    setDragging(true);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    active.width = clamp(active.start + (event.clientX - active.x) * (side === 'left' ? 1 : -1));
    setPreferred(active.width);
  }

  function onLostPointerCapture(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId) return;
    drag.current = null;
    setDragging(false);
    if (active.width !== active.start) save(active.width);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const step = side === 'left' ? 16 : -16;
    const next = event.key === 'ArrowLeft' ? width - step : event.key === 'ArrowRight' ? width + step
      : event.key === 'Home' ? config.min : event.key === 'End' ? limit : null;
    if (next === null) return;
    event.preventDefault();
    save(clamp(next));
  }

  return { id, hostRef: (element: HTMLElement | null) => { host.current = element; }, width, dragging, separator: {
    role: 'separator' as const, tabIndex: 0, 'aria-controls': id,
    'aria-orientation': 'vertical' as const, 'aria-valuemin': config.min,
    'aria-valuemax': limit, 'aria-valuenow': width,
    onPointerDown, onPointerMove, onLostPointerCapture, onKeyDown,
  } };
}
