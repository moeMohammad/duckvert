import { useEffect, useId, useState } from 'react';
import type { EngineStatus } from '../../../shared/engines.ts';
import type { AboutInfo, IntegrationStatus } from '../../../shared/ipc.ts';
import type { Settings } from '../../../shared/settings.ts';
import { TIMEOUT_MAX, TIMEOUT_MIN } from '../../../shared/settings.ts';
import type { UpdateStatus } from '../../../shared/update.ts';
import { api } from '../lib/api.ts';
import { UI } from '../lib/messages.ts';
import { useStore } from '../lib/use-store.ts';
import { engines, settings, update } from '../stores/index.ts';

const select = (s: Settings) => s;
const selectUpdate = (s: UpdateStatus | null) => s;

function updateLine(s: UpdateStatus | null): string {
  if (!s) return UI.update.never;
  switch (s.state) {
    case 'checking':
      return UI.update.checking;
    case 'up-to-date':
      return UI.update.upToDate(s.current);
    case 'available':
      return UI.update.available(s.latest ?? '');
    case 'downloading':
      return UI.update.downloading(Math.round((s.progress ?? 0) * 100));
    case 'installing':
      return UI.update.installing;
    case 'error':
      return s.detail ?? UI.update.failed;
    default:
      return s.checkedAt
        ? UI.update.lastChecked(new Date(s.checkedAt).toLocaleString())
        : UI.update.never;
  }
}

function UpdatesSection({ autoCheck }: { autoCheck: boolean }) {
  const id = useId();
  const status = useStore(update, selectUpdate);
  const [checking, setChecking] = useState(false);
  return (
    <section aria-labelledby="set-updates">
      <h2 id="set-updates">{UI.update.title}</h2>
      <div className="field field-check">
        <input
          id={id}
          type="checkbox"
          checked={autoCheck}
          aria-describedby={`${id}-detail`}
          onChange={(e) => save({ updates: { autoCheck: e.target.checked } })}
        />
        <label htmlFor={id}>{UI.update.autoCheck}</label>
      </div>
      <p id={`${id}-detail`} className="muted">
        {UI.update.autoCheckDetail}
      </p>
      <p role="status">{updateLine(status)}</p>
      <div className="actions">
        <button
          type="button"
          disabled={checking || status?.state === 'downloading' || status?.state === 'installing'}
          onClick={async () => {
            setChecking(true);
            try {
              update.set(await api.updateCheck());
            } finally {
              setChecking(false);
            }
          }}
        >
          {UI.update.checkNow}
        </button>
        {status?.state === 'available' && status.canInstall && (
          <button
            type="button"
            className="primary"
            onClick={() => void api.updateInstall().catch(() => {})}
          >
            {UI.update.installRestart}
          </button>
        )}
        {status?.latest && status.state !== 'up-to-date' && (
          <button type="button" onClick={() => void api.updateOpenPage()}>
            {status.canInstall ? UI.update.releasePage : UI.update.downloadPage}
          </button>
        )}
      </div>
      {status?.state === 'available' && !status.canInstall && status.detail && (
        <p className="muted">{status.detail}</p>
      )}
    </section>
  );
}
const selectEngines = (s: ReturnType<typeof engines.get>) => s;

function AboutSection() {
  const [about, setAbout] = useState<AboutInfo | null>(null);
  useEffect(() => {
    void api.appAbout().then(setAbout);
  }, []);
  return (
    <section aria-labelledby="set-about">
      <h2 id="set-about">{UI.about.title}</h2>
      {about && (
        <>
          <p>{UI.about.version(about.version)}</p>
          <p className="muted">
            {UI.about.runtime(about.electron, about.chrome)} · {UI.about.ffmpeg(about.ffmpeg)}
          </p>
          <details className="licences">
            <summary>{UI.about.licences}</summary>
            {about.licences ? (
              <textarea readOnly rows={16} aria-label={UI.about.licences} value={about.licences} />
            ) : (
              <p className="muted">{UI.about.noLicences}</p>
            )}
          </details>
        </>
      )}
    </section>
  );
}

function IntegrationSection({ enabled }: { enabled: boolean }) {
  const id = useId();
  const [status, setStatus] = useState<IntegrationStatus | null>(null);
  const [busy, setBusy] = useState(false);
  // Shown at once on click; the saved setting arrives a moment later and wins.
  const [checked, setChecked] = useState(enabled);
  useEffect(() => setChecked(enabled), [enabled]);
  useEffect(() => {
    void api.integrationStatus().then(setStatus);
  }, []);
  return (
    <section aria-labelledby="set-integration">
      <h2 id="set-integration">{UI.integration.title}</h2>
      <div className="field field-check">
        <input
          id={id}
          type="checkbox"
          checked={checked}
          disabled={busy || status?.supported === false}
          aria-describedby={`${id}-detail`}
          onChange={async (e) => {
            const on = e.target.checked;
            setChecked(on);
            setBusy(true);
            try {
              setStatus(await api.integrationSet({ enabled: on }));
            } finally {
              setBusy(false);
            }
          }}
        />
        <label htmlFor={id}>{UI.integration.toggle}</label>
      </div>
      <p id={`${id}-detail`} className="muted" role="status">
        {status ? status.detail : UI.integration.checking}
      </p>
    </section>
  );
}

function EnginesSection() {
  const state = useStore(engines, selectEngines);
  const [error, setError] = useState<string | null>(null);
  const lo = state.status?.libreoffice;
  const update = (status: EngineStatus | null) => {
    if (status) engines.set((s) => ({ ...s, status }));
  };
  const act = async (fn: () => Promise<EngineStatus | null>) => {
    setError(null);
    try {
      update(await fn());
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <section aria-labelledby="set-engines">
      <h2 id="set-engines">{UI.engines.settingsTitle}</h2>
      <dl className="engine-list">
        <dt>{UI.engines.ffmpeg}</dt>
        <dd>{state.status?.ffmpeg.version ?? '—'}</dd>
        <dt>{UI.engines.libreoffice}</dt>
        <dd>
          {lo?.state === 'found' ? (
            <>
              {lo.version} — {lo.source ? UI.engines.sources[lo.source] : ''}
              <br />
              <span className="muted" title={lo.path ?? ''}>
                {lo.path}
              </span>
            </>
          ) : lo?.state === 'installing' ? (
            UI.engines.phases.download
          ) : (
            UI.engines.notFound
          )}
        </dd>
      </dl>
      <div className="actions">
        {lo?.state !== 'found' && lo?.download && (
          <button
            type="button"
            onClick={() => {
              engines.set((s) => ({ ...s, dialog: 'installing', progress: null }));
              void api.enginesLibreofficeInstall();
            }}
          >
            {UI.engines.install}
          </button>
        )}
        {lo?.privateInstalled && (
          <button type="button" onClick={() => void act(() => api.enginesLibreofficeRemove())}>
            {UI.engines.remove}
          </button>
        )}
        <button type="button" onClick={() => void act(() => api.enginesLibreofficeChoose())}>
          {UI.engines.chooseExisting}
        </button>
        {lo?.source === 'custom' && (
          <button
            type="button"
            onClick={() => void act(() => api.enginesLibreofficeSetPath({ path: null }))}
          >
            {UI.engines.useAutomatic}
          </button>
        )}
      </div>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** Shown at once, saved in the background; main's answer (or, on failure, its state) wins. */
function save(patch: Partial<Settings>) {
  settings.set({ ...settings.get(), ...patch });
  void api.settingsSet(patch).then(
    (s) => settings.set(s),
    () => api.settingsGet().then((s) => settings.set(s)),
  );
}

export function SettingsScreen() {
  const s = useStore(settings, select);
  const ids = {
    theme: useId(),
    conflict: useId(),
    light: useId(),
    heavy: useId(),
    notify: useId(),
    officeTimeout: useId(),
  };
  return (
    <div className="settings">
      <section aria-labelledby="set-general">
        <h2 id="set-general">General</h2>
        <div className="field">
          <label htmlFor={ids.theme}>Theme</label>
          <select
            id={ids.theme}
            value={s.theme}
            onChange={(e) => save({ theme: e.target.value as Settings['theme'] })}
          >
            <option value="system">Same as the system</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </div>
        <fieldset className="field">
          <legend>Default output location</legend>
          <label>
            <input
              type="radio"
              name="output"
              checked={s.output.mode === 'beside-source'}
              onChange={() => save({ output: { mode: 'beside-source' } })}
            />{' '}
            Next to the original files
          </label>
          <label>
            <input
              type="radio"
              name="output"
              checked={s.output.mode === 'folder'}
              onChange={async () => {
                const folder = await api.dialogPickFolder();
                if (folder) save({ output: { mode: 'folder', folder } });
              }}
            />{' '}
            Always in this folder{s.output.mode === 'folder' ? `: ${s.output.folder}` : '…'}
          </label>
        </fieldset>
        <div className="field">
          <label htmlFor={ids.conflict}>When a file with the same name exists</label>
          <select
            id={ids.conflict}
            value={s.onConflict}
            onChange={(e) => save({ onConflict: e.target.value as Settings['onConflict'] })}
          >
            <option value="rename">Add a number, like “photo (1).jpg”</option>
            <option value="overwrite">Replace it</option>
            <option value="skip">Skip the file</option>
          </select>
        </div>
        <div className="field field-check">
          <input
            id={ids.notify}
            type="checkbox"
            checked={s.notifyOnFinish}
            onChange={(e) => save({ notifyOnFinish: e.target.checked })}
          />
          <label htmlFor={ids.notify}>
            Notify me when a batch finishes while the window is in the background
          </label>
        </div>
      </section>
      <section aria-labelledby="set-perf">
        <h2 id="set-perf">Performance</h2>
        <div className="field">
          <label htmlFor={ids.light}>Images, audio, documents and data at once</label>
          <select
            id={ids.light}
            value={String(s.concurrency.light)}
            onChange={(e) =>
              save({
                concurrency: {
                  ...s.concurrency,
                  light: e.target.value === 'auto' ? 'auto' : Number(e.target.value),
                },
              })
            }
          >
            <option value="auto">Automatic</option>
            {[1, 2, 3, 4, 6, 8].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.heavy}>Videos at once</label>
          <select
            id={ids.heavy}
            value={String(s.concurrency.heavy)}
            onChange={(e) =>
              save({ concurrency: { ...s.concurrency, heavy: Number(e.target.value) as 1 | 2 } })
            }
          >
            <option value="1">1</option>
            <option value="2">2</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor={ids.officeTimeout}>Time limit for each Office document (seconds)</label>
          <input
            id={ids.officeTimeout}
            type="number"
            min={TIMEOUT_MIN}
            max={TIMEOUT_MAX}
            step={10}
            defaultValue={s.libreoffice.timeoutSeconds}
            key={s.libreoffice.timeoutSeconds}
            onBlur={(e) => {
              const n = Number(e.target.value);
              if (Number.isFinite(n) && n !== s.libreoffice.timeoutSeconds)
                save({ libreoffice: { ...s.libreoffice, timeoutSeconds: n } });
            }}
          />
        </div>
      </section>
      <UpdatesSection autoCheck={s.updates.autoCheck} />
      <IntegrationSection enabled={s.integration.contextMenu} />
      <EnginesSection />
      <AboutSection />
    </div>
  );
}
