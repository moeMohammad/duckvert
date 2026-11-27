import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { VIRTUALISE_FROM, visibleRange } from '../lib/virtual.ts';

/** Renders all rows for short lists; only the visible ones (plus a margin) for long ones. */
export function VirtualList<T>({
  items,
  rowHeight,
  render,
  label,
}: {
  items: readonly T[];
  rowHeight: number;
  render(item: T, index: number): ReactNode;
  label: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  const virtual = items.length > VIRTUALISE_FROM;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !virtual) return;
    const update = () => setView({ top: el.scrollTop, height: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    el.addEventListener('scroll', update, { passive: true });
    return () => {
      ro.disconnect();
      el.removeEventListener('scroll', update);
    };
  }, [virtual]);
  if (!virtual) {
    return (
      <ul className="list" aria-label={label}>
        {items.map((item, i) => render(item, i))}
      </ul>
    );
  }
  const { start, end } = visibleRange(view.top, view.height, rowHeight, items.length);
  return (
    <div ref={ref} className="list list-virtual">
      <div style={{ height: items.length * rowHeight, position: 'relative' }}>
        <ul
          aria-label={label}
          style={{ position: 'absolute', top: start * rowHeight, left: 0, right: 0 }}
        >
          {items.slice(start, end).map((item, i) => render(item, start + i))}
        </ul>
      </div>
    </div>
  );
}
