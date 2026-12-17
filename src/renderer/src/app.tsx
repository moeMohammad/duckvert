import { useEffect, useState } from 'react';
import { EngineDialog } from './components/engine-dialog.tsx';
import { Icon, type IconName } from './components/icons.tsx';
import { UpdateBanner } from './components/update-banner.tsx';
import { announcements } from './lib/announce.ts';
import { api } from './lib/api.ts';
import { UI } from './lib/messages.ts';
import { useStore } from './lib/use-store.ts';
import { CompressScreen } from './screens/compress.tsx';
import { ConvertScreen } from './screens/convert.tsx';
import { PdfToolsScreen } from './screens/pdf-tools.tsx';
import { SettingsScreen } from './screens/settings.tsx';
import { connect, files, settings } from './stores/index.ts';

type Screen = 'convert' | 'compress' | 'pdf' | 'settings';

const SCREENS: { id: Screen; icon: IconName }[] = [
  { id: 'convert', icon: 'convert' },
  { id: 'compress', icon: 'compress' },
  { id: 'pdf', icon: 'pdf' },
  { id: 'settings', icon: 'settings' },
];

const selectTheme = (s: ReturnType<typeof settings.get>) => s.theme;
const selectAnnouncement = (a: { text: string; n: number }) => a;

export function App() {
  const [screen, setScreen] = useState<Screen>('convert');
  const theme = useStore(settings, selectTheme);
  const announcement = useStore(announcements, selectAnnouncement);

  useEffect(() => {
    void connect();
    // Files from the command line or the file manager's right-click entry go to Convert.
    const off = api.onIntakeFiles((r) => {
      files.add(r.files, r.truncated);
      setScreen('convert');
    });
    void api.intakeReady();
    return off;
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('theme-dark', theme === 'dark');
    root.classList.toggle('theme-light', theme === 'light');
  }, [theme]);

  return (
    <div className="app">
      <nav className="sidebar" aria-label="Main">
        <div className="brand">{UI.appName}</div>
        <ul>
          {SCREENS.map((s) => (
            <li key={s.id}>
              <button
                type="button"
                aria-current={s.id === screen ? 'page' : undefined}
                onClick={() => setScreen(s.id)}
              >
                <Icon name={s.icon} /> {UI.screens[s.id]}
              </button>
            </li>
          ))}
        </ul>
      </nav>
      <main className="screen">
        <UpdateBanner />
        <h1>{UI.screens[screen]}</h1>
        {screen === 'convert' && <ConvertScreen />}
        {screen === 'compress' && <CompressScreen onConvertInstead={() => setScreen('convert')} />}
        {screen === 'pdf' && <PdfToolsScreen />}
        {screen === 'settings' && <SettingsScreen />}
      </main>
      <EngineDialog />
      <div className="visually-hidden" aria-live="polite" role="status">
        <span key={announcement.n}>{announcement.text}</span>
      </div>
    </div>
  );
}
