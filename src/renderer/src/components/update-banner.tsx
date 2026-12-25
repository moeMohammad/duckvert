import { useState } from 'react';
import type { UpdateStatus } from '../../../shared/update.ts';
import { api } from '../lib/api.ts';
import { UI } from '../lib/messages.ts';
import { useStore } from '../lib/use-store.ts';
import { update } from '../stores/index.ts';

const select = (s: UpdateStatus | null) => s;

/** Tells the user about a new version and installs it on request. */
export function UpdateBanner() {
  const status = useStore(update, select);
  // "Later" hides this version until the app starts again; a newer version shows again.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!status?.latest) return null;
  const working = status.state === 'downloading' || status.state === 'installing';
  const failed = status.state === 'error' && status.progress === null && error !== null;
  if (status.state !== 'available' && !working && !failed) return null;
  if (dismissed === status.latest && !working) return null;

  const install = async () => {
    setError(null);
    try {
      await api.updateInstall();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <section className="update-banner" role="status" aria-label={UI.update.title}>
      <p>
        {status.state === 'downloading'
          ? UI.update.downloading(Math.round((status.progress ?? 0) * 100))
          : status.state === 'installing'
            ? UI.update.installing
            : failed
              ? `${UI.update.failed}: ${error}`
              : UI.update.available(status.latest)}
      </p>
      {status.state === 'downloading' && (
        <progress value={status.progress ?? 0} max={1} aria-label={UI.update.title} />
      )}
      {!working && (
        <div className="actions">
          {status.canInstall ? (
            <button type="button" className="primary" onClick={() => void install()}>
              {failed ? UI.update.tryAgain : UI.update.installRestart}
            </button>
          ) : (
            <button type="button" className="primary" onClick={() => void api.updateOpenPage()}>
              {UI.update.downloadPage}
            </button>
          )}
          {status.canInstall && (
            <button type="button" onClick={() => void api.updateOpenPage()}>
              {UI.update.releasePage}
            </button>
          )}
          <button type="button" onClick={() => setDismissed(status.latest)}>
            {UI.update.later}
          </button>
        </div>
      )}
      {status.state === 'available' && status.detail && <p className="muted">{status.detail}</p>}
    </section>
  );
}
