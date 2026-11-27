// "LibreOffice is needed": download, choose an existing install, or not now.
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api.ts';
import { formatBytes } from '../lib/format.ts';
import { UI } from '../lib/messages.ts';
import { useStore } from '../lib/use-store.ts';
import { engines } from '../stores/index.ts';

const select = (s: ReturnType<typeof engines.get>) => s;

export function EngineDialog() {
  const state = useStore(engines, select);
  const ref = useRef<HTMLDialogElement>(null);
  const [chooseError, setChooseError] = useState<string | null>(null);
  const open = state.dialog !== 'closed';
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    if (state.dialog === 'installed') {
      const t = setTimeout(() => engines.set((s) => ({ ...s, dialog: 'closed' })), 1500);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [state.dialog]);

  const close = () => engines.set((s) => ({ ...s, dialog: 'closed' }));
  const notNow = () => {
    void api.enginesLibreofficeDecline();
    close();
  };
  const choose = async () => {
    setChooseError(null);
    try {
      const status = await api.enginesLibreofficeChoose();
      if (status?.libreoffice.state === 'found') {
        engines.set((s) => ({ ...s, status, dialog: 'closed' }));
      }
    } catch (err) {
      setChooseError(err instanceof Error ? err.message : String(err));
    }
  };
  const d = state.download;
  const p = state.progress;
  return (
    <dialog
      ref={ref}
      className="modal"
      aria-labelledby="engine-title"
      onCancel={(e) => {
        if (state.dialog === 'installing') e.preventDefault();
        else notNow();
      }}
    >
      <header>
        <h2 id="engine-title">{UI.engines.neededTitle}</h2>
      </header>
      <div className="modal-body">
        {state.dialog === 'needed' && (
          <>
            <p>{UI.engines.neededBody}</p>
            {d ? (
              <>
                <p>{UI.engines.size(formatBytes(d.size), d.version)}</p>
                <p className="muted">{UI.engines.source(d.host)}</p>
              </>
            ) : (
              <p className="warning">{UI.engines.unavailable}</p>
            )}
          </>
        )}
        {state.dialog === 'installing' && (
          <>
            <p>{p ? UI.engines.phases[p.phase] : UI.engines.phases.download}</p>
            <progress
              aria-label="LibreOffice download"
              {...(p?.fraction == null ? {} : { value: p.fraction, max: 1 })}
            />
          </>
        )}
        {state.dialog === 'failed' && (
          <>
            <p className="field-error" role="alert">
              {UI.engines.failed} {state.error?.message}
            </p>
            <button type="button" onClick={() => void api.enginesLibreofficeOpenDownloadPage()}>
              {UI.engines.manualPage}
            </button>
          </>
        )}
        {state.dialog === 'installed' && <p role="status">{UI.engines.installed}</p>}
        {chooseError && (
          <p className="field-error" role="alert">
            {chooseError}
          </p>
        )}
      </div>
      <footer>
        {(state.dialog === 'needed' || state.dialog === 'failed') && (
          <>
            {d && (
              <button
                type="button"
                className="primary"
                onClick={() => void api.enginesLibreofficeInstall()}
              >
                {UI.engines.download}
              </button>
            )}
            <button type="button" onClick={() => void choose()}>
              {UI.engines.chooseExisting}
            </button>
            <button type="button" onClick={notNow}>
              {UI.engines.notNow}
            </button>
          </>
        )}
        {state.dialog === 'installing' && (
          <button type="button" onClick={() => void api.enginesLibreofficeCancelInstall()}>
            {UI.engines.cancelDownload}
          </button>
        )}
        {state.dialog === 'installed' && (
          <button type="button" onClick={close}>
            {UI.close}
          </button>
        )}
      </footer>
    </dialog>
  );
}
