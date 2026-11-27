import { useId } from 'react';
import type { Settings } from '../../../shared/settings.ts';
import { api } from '../lib/api.ts';
import { useStore } from '../lib/use-store.ts';
import { settings } from '../stores/index.ts';

const select = (s: Settings) => s;

function save(patch: Partial<Settings>) {
  void api.settingsSet(patch).then((s) => settings.set(s));
}

export function SettingsScreen() {
  const s = useStore(settings, select);
  const ids = {
    theme: useId(),
    conflict: useId(),
    light: useId(),
    heavy: useId(),
    notify: useId(),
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
      </section>
    </div>
  );
}
