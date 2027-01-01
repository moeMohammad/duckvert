import { type ReactNode, useState } from 'react';
import { api } from '../lib/api.ts';
import { UI } from '../lib/messages.ts';
import { Icon } from './icons.tsx';

/** Accepts dropped files and folders anywhere inside; paths come from the preload, never from File objects. */
export function DropZone({
  onPaths,
  children,
  compact,
}: {
  onPaths(paths: string[]): void;
  children?: ReactNode;
  compact: boolean;
}) {
  const [over, setOver] = useState(false);
  return (
    <section
      className={`drop-zone${over ? ' drop-over' : ''}${compact ? ' drop-compact' : ''}`}
      aria-label="Files"
      onDragOver={(e) => {
        // A row or page being moved inside a list is not something to add.
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const paths = [...e.dataTransfer.files]
          .map((f) => api.getPathForFile(f))
          .filter((p) => p !== '');
        if (paths.length > 0) onPaths(paths);
      }}
    >
      {!compact && (
        <div className="drop-hint">
          <Icon name="folder" size={32} />
          <p>{UI.dropHint}</p>
        </div>
      )}
      {children}
    </section>
  );
}
