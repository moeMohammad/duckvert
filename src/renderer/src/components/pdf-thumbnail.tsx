import { useEffect, useRef, useState } from 'react';
import type { FileInfo } from '../../../shared/files.ts';
import type { PdfPreview } from '../../../shared/ipc.ts';
import { api } from '../lib/api.ts';
import { UI } from '../lib/messages.ts';
import { createPreviewCache } from '../lib/pdf-previews.ts';
import { Icon } from './icons.tsx';

const loadPreview = createPreviewCache((request) => api.pdfPreview(request));

/** The first page and the page count. Rendered only once its row has been scrolled into view. */
export function PdfThumbnail({ file }: { file: FileInfo }) {
  const ref = useRef<HTMLElement>(null);
  const [preview, setPreview] = useState<PdfPreview | null | 'loading'>('loading');
  const { path, bytes } = file;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let gone = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      observer.disconnect();
      void loadPreview({ path, bytes }).then((p) => {
        if (!gone) setPreview(p);
      });
    });
    observer.observe(el);
    return () => {
      gone = true;
      observer.disconnect();
    };
  }, [path, bytes]);
  const ready = preview !== null && preview !== 'loading';
  return (
    <figure className="pdf-thumbnail" ref={ref}>
      <div className="pdf-thumbnail-page">
        {ready ? (
          // Not draggable itself: dragging it moves the row.
          <img src={preview.image} alt={UI.preview.firstPage(file.name)} draggable={false} />
        ) : (
          <Icon name="pdf" size={24} />
        )}
      </div>
      <figcaption className="muted">
        {ready ? UI.preview.pages(preview.pages) : preview === null ? UI.preview.none : ''}
      </figcaption>
    </figure>
  );
}
