// Every page of the PDFs to merge, as cards that can be put in any order by mouse or keyboard.
import {
  type DragEvent,
  type KeyboardEvent,
  memo,
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import type { FileInfo } from '../../../shared/files.ts';
import { announce } from '../lib/announce.ts';
import { type MergePage, pageKey } from '../lib/merge-pages.ts';
import { UI } from '../lib/messages.ts';
import { Icon } from './icons.tsx';
import { PageThumbnail } from './page-thumbnail.tsx';

interface Drop {
  index: number;
  side: 'before' | 'after';
}

const PageCard = memo(function PageCard({
  file,
  page,
  index,
  total,
  active,
  dragged,
  drop,
  onActivate,
  onDragStart,
  onRemove,
}: {
  file: FileInfo;
  page: number | null;
  index: number;
  total: number;
  active: boolean;
  dragged: boolean;
  drop: Drop['side'] | undefined;
  onActivate(index: number): void;
  onDragStart(index: number): void;
  onRemove(index: number): void;
}) {
  const label = UI.pages.label(file.name, page);
  return (
    <li
      className={`page-card${dragged ? ' page-dragged' : ''}${drop ? ` page-drop-${drop}` : ''}`}
      data-index={index}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.effectAllowed = 'move';
        onDragStart(index);
      }}
    >
      <button
        type="button"
        className="page-select"
        aria-label={UI.pages.position(label, index + 1, total)}
        title={file.path}
        // One Tab stop for the whole grid; the arrow keys move inside it.
        tabIndex={active ? 0 : -1}
        onFocus={() => onActivate(index)}
      >
        <PageThumbnail path={file.path} bytes={file.bytes} page={page ?? 1} />
        <span className="page-number">{UI.pages.short(page)}</span>
        <span className="page-file muted">{file.name}</span>
      </button>
      <button
        type="button"
        className="icon-button page-remove"
        aria-label={`${UI.remove} ${label}`}
        // Delete does the same from the keyboard.
        tabIndex={-1}
        onClick={() => onRemove(index)}
      >
        <Icon name="x" />
      </button>
    </li>
  );
});

export function PageGrid({
  pages,
  files,
  onMove,
  onRemove,
}: {
  pages: MergePage[];
  files: FileInfo[];
  onMove(from: number, to: number): void;
  onRemove(index: number): void;
}) {
  const grid = useRef<HTMLOListElement>(null);
  const help = useId();
  const [active, setActive] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const refocus = useRef(false);
  const current = Math.min(active, pages.length - 1);
  const byPath = new Map(files.map((f) => [f.path, f]));

  const focusCard = (index: number) => {
    const card = grid.current?.children[index];
    card?.querySelector<HTMLElement>('.page-select')?.focus();
    // React puts the focus back on a card it moved, but keeps the old scroll position, and
    // focusing it once more does not scroll.
    card?.scrollIntoView({ block: 'nearest' });
  };

  // After a change the focus is on the page that moved, or on the one after a removed page.
  useLayoutEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    focusCard(current);
  });

  const labelAt = (index: number) => {
    const p = pages[index];
    return p ? UI.pages.label(byPath.get(p.path)?.name ?? '', p.page) : '';
  };

  const move = (from: number, to: number) => {
    if (to === from || to < 0 || to >= pages.length) return;
    announce(UI.pages.moved(labelAt(from), to + 1, pages.length));
    setActive(to);
    onMove(from, to);
  };

  const remove = (index: number) => {
    announce(UI.pages.removed(labelAt(index)));
    setActive(Math.min(index, Math.max(0, pages.length - 2)));
    onRemove(index);
  };
  // The cards are memoised: with thousands of them, a drag must not draw them all again.
  const removeRef = useRef(remove);
  removeRef.current = remove;
  const removeAt = useCallback((index: number) => removeRef.current(index), []);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey || !grid.current) return;
    const columns = getComputedStyle(grid.current).gridTemplateColumns.split(' ').length;
    const last = pages.length - 1;
    const targets: Record<string, number> = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      ArrowUp: current - columns,
      // From the row above a short last row, "down" still reaches the last page.
      ArrowDown:
        Math.floor(current / columns) < Math.floor(last / columns)
          ? Math.min(current + columns, last)
          : current,
      Home: 0,
      End: last,
    };
    const to = targets[e.key];
    if (to !== undefined) {
      e.preventDefault();
      if (to < 0 || to > last) return;
      if (e.altKey) {
        refocus.current = to !== current;
        move(current, to);
      } else focusCard(to);
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      refocus.current = true;
      remove(current);
    }
  };

  /** Beside which card a page let go here would land. */
  const dropAt = (e: DragEvent): Drop | null => {
    const card = (e.target as Element).closest<HTMLElement>('.page-card');
    if (card) {
      const { left, width } = card.getBoundingClientRect();
      const side = e.clientX < left + width / 2 ? 'before' : 'after';
      return { index: Number(card.dataset.index), side };
    }
    // Between cards the last mark stays; the space behind the last card means the end.
    const end = grid.current?.lastElementChild?.getBoundingClientRect();
    if (end && (e.clientY > end.bottom || (e.clientY >= end.top && e.clientX > end.right)))
      return { index: pages.length - 1, side: 'after' };
    return drop;
  };

  const onDragOver = (e: DragEvent) => {
    if (drag === null) return;
    e.preventDefault();
    // The drop zone around the grid takes files; this is not one.
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'move';
    const next = dropAt(e);
    if (next?.index !== drop?.index || next?.side !== drop?.side) setDrop(next);
  };

  const endDrag = () => {
    setDrag(null);
    setDrop(null);
  };

  const onDrop = (e: DragEvent) => {
    if (drag === null) return;
    e.preventDefault();
    e.stopPropagation();
    // Not the last mark: a quick release can be ahead of it.
    const at = dropAt(e);
    if (at) {
      const gap = at.index + (at.side === 'after' ? 1 : 0);
      move(drag, gap > drag ? gap - 1 : gap);
    }
    endDrag();
  };

  return (
    <>
      <p className="page-help muted" id={help}>
        {UI.pages.help}
      </p>
      <ol
        className="page-grid"
        ref={grid}
        aria-label={UI.pages.title}
        aria-describedby={help}
        onKeyDown={onKeyDown}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragEnd={endDrag}
      >
        {pages.map((p, i) => {
          const file = byPath.get(p.path);
          return file ? (
            <PageCard
              key={pageKey(p)}
              file={file}
              page={p.page}
              index={i}
              total={pages.length}
              active={i === current}
              dragged={i === drag}
              drop={drop?.index === i ? drop.side : undefined}
              onActivate={setActive}
              onDragStart={setDrag}
              onRemove={removeAt}
            />
          ) : null;
        })}
      </ol>
    </>
  );
}
