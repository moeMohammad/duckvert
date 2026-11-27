import { useEffect, useState } from 'react';
import { api } from './lib/api.ts';

type Screen = 'convert' | 'compress' | 'pdf' | 'settings';

const SCREENS: { id: Screen; label: string }[] = [
  { id: 'convert', label: 'Convert' },
  { id: 'compress', label: 'Compress' },
  { id: 'pdf', label: 'PDF tools' },
  { id: 'settings', label: 'Settings' },
];

export function App() {
  const [screen, setScreen] = useState<Screen>('convert');
  const [jobCount, setJobCount] = useState<number | null>(null);

  useEffect(() => {
    api.jobsList().then((jobs) => setJobCount(jobs.length));
  }, []);

  const current = SCREENS.find((s) => s.id === screen) ?? SCREENS[0];
  return (
    <div className="app">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">Duckvert</div>
        <ul>
          {SCREENS.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                aria-current={s.id === screen ? 'page' : undefined}
                onClick={() => setScreen(s.id)}
              >
                {s.label}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <main className="screen">
        <h1>{current?.label}</h1>
        <p>{jobCount === null ? 'Connecting…' : `${jobCount} jobs`}</p>
      </main>
    </div>
  );
}
