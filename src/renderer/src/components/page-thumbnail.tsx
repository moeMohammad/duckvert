import { useEffect, useRef, useState } from 'react';
import type { PdfPreview } from '../../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { UI } from '../lib/messages.ts';
import { createPreviewCache } from '../lib/pdf-previews.ts';
import { Icon } from './icons.tsx';

export const loadPreview = createPreviewCache((request) => api.pdfPreview(request));

/** Scrolling past a page must not ask for it: only a page that stays in view this long does. */
const SETTLE_MS = 100;

/** A picture of one page, drawn once it has been scrolled into view. Decorative: its card names it. */
export function PageThumbnail({
  path,
  bytes,
  page,
}: {
  path: string;
  bytes: number;
  page: number;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [preview, setPreview] = useState<PdfPreview | null | 'loading'>('loading');
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let gone = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new IntersectionObserver((entries) => {
      clearTimeout(timer);
      if (!entries.at(-1)?.isIntersecting) return;
      timer = setTimeout(() => {
        observer.disconnect();
        void loadPreview({ path, bytes }, page).then((p) => {
          if (!gone) setPreview(p);
        });
      }, SETTLE_MS);
    });
    observer.observe(el);
    return () => {
      gone = true;
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [path, bytes, page]);
  return (
    <span className="page-thumbnail" ref={ref}>
      {preview !== null && preview !== 'loading' ? (
        // Not draggable itself: dragging it moves the card.
        <img src={preview.image} alt="" draggable={false} />
      ) : (
        <>
          <Icon name="pdf" size={24} />
          {preview === null && <span className="muted">{UI.pages.noPreview}</span>}
        </>
      )}
    </span>
  );
}
