// Pictures of the pages in Merge, asked for once per page.
import type { FileInfo } from '../../../shared/files.ts';
import type { PdfPreview } from '../../../shared/ipc.ts';

type Load = (request: { path: string; page: number }) => Promise<PdfPreview | null>;

/** About 15 KB each. The oldest go first; one that is needed again is rendered again. */
export const MAX_PREVIEWS = 1000;

export function createPreviewCache(load: Load) {
  const cache = new Map<string, Promise<PdfPreview | null>>();
  return (file: Pick<FileInfo, 'path' | 'bytes'>, page: number): Promise<PdfPreview | null> => {
    const key = `${page}:${file.bytes}:${file.path}`;
    const known = cache.get(key);
    if (known) return known;
    const preview = load({ path: file.path, page }).catch(() => null);
    cache.set(key, preview);
    for (const old of cache.keys()) {
      if (cache.size <= MAX_PREVIEWS) break;
      cache.delete(old);
    }
    // A failure is not kept: the file may be readable the next time.
    void preview.then((p) => {
      if (p === null && cache.get(key) === preview) cache.delete(key);
    });
    return preview;
  };
}
