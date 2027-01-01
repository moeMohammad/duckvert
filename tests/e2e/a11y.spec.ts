// Keyboard, screen reader, motion, contrast and zoom checks, plus the long-name and
// screenshot checks of the UI.
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { GENERATED_FIXTURES_DIR } from '../helpers/paths.ts';
import { addFiles, type Launched, launch, stubOpenDialog } from './app.ts';

let run: Launched;
let dir: string;

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'duckvert-e2e-a11y-'));
  run = await launch();
});

test.afterEach(async () => {
  await run.close();
  rmSync(dir, { recursive: true, force: true });
});

const SCREENS = ['Convert', 'Compress', 'PDF tools', 'Settings'] as const;

function copy(name: string, as = name): string {
  const p = join(dir, as);
  copyFileSync(join(GENERATED_FIXTURES_DIR, name), p);
  return p;
}

/** Visible, enabled, focusable controls with the name a screen reader would read. */
async function controls(page: Page) {
  return page.evaluate(() => {
    const sel =
      'button, select, input, textarea, a[href], summary, [tabindex]:not([tabindex="-1"])';
    const out: { key: string; name: string }[] = [];
    document.querySelectorAll<HTMLElement>(sel).forEach((el, i) => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      if ((el as HTMLButtonElement).disabled) return;
      if (el.closest('[inert], dialog:not([open])')) return;
      // Content of a closed <details> is hidden even though Chromium still gives it a box.
      const shut = el.closest('details:not([open])');
      if (shut && el.parentElement?.closest('summary') === null && el.tagName !== 'SUMMARY') return;
      // A radio group is one Tab stop: only its checked (or first) radio takes focus.
      if (el instanceof HTMLInputElement && el.type === 'radio') {
        const group = [
          ...document.querySelectorAll<HTMLInputElement>(`input[type=radio][name="${el.name}"]`),
        ];
        const stop = group.find((r) => r.checked) ?? group[0];
        if (stop !== el) return;
      }
      const labelledBy = el.getAttribute('aria-labelledby');
      const labels = (el as HTMLInputElement).labels;
      const name = (
        el.getAttribute('aria-label') ??
        (labelledBy ? document.getElementById(labelledBy)?.textContent : null) ??
        (labels && labels.length > 0 ? labels[0]?.textContent : null) ??
        el.textContent ??
        el.getAttribute('title') ??
        ''
      ).trim();
      el.dataset.a11yKey = String(i);
      out.push({ key: String(i), name });
    });
    return out;
  });
}

test('E-A11Y-01 every control on each screen is reachable with Tab and has a name', async () => {
  await addFiles(run, [copy('gradient.png', 'one.png')]);
  for (const screen of SCREENS) {
    await run.page.getByRole('button', { name: screen, exact: true }).click();
    // Settings fills in its About section after a moment; wait so the list is final.
    if (screen === 'Settings')
      await expect(run.page.getByText('Third-party licences')).toBeVisible();
    const list = await controls(run.page);
    expect(list.length).toBeGreaterThan(2);
    for (const c of list) expect(c.name, `control ${c.key} on ${screen}`).not.toBe('');
    // Walk the Tab order once round and collect what got focus.
    await run.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const reached = new Set<string>();
    for (let i = 0; i < list.length + 10; i++) {
      await run.page.keyboard.press('Tab');
      const key = await run.page.evaluate(
        () => (document.activeElement as HTMLElement | null)?.dataset.a11yKey ?? '',
      );
      if (key) reached.add(key);
    }
    const missed = list.filter((c) => !reached.has(c.key)).map((c) => c.name);
    expect(missed, `not reachable with Tab on ${screen}`).toEqual([]);
  }
});

test('E-A11Y-02 the convert flow works with the keyboard alone', async () => {
  const src = copy('gradient.png', 'keys.png');
  await stubOpenDialog(run.app, [src]);
  await run.page.getByRole('button', { name: 'Add files…' }).focus();
  await run.page.keyboard.press('Enter');
  const target = run.page.getByLabel('Target format for keys.png');
  await expect(target).toBeVisible();
  // Tab from "Add files…" until the target menu has focus, then pick JPEG by typing.
  for (let i = 0; i < 15 && !(await target.evaluate((e) => e === document.activeElement)); i++)
    await run.page.keyboard.press('Tab');
  await expect(target).toBeFocused();
  await run.page.keyboard.type('JPEG');
  await expect(target).toHaveValue('jpg');
  const start = run.page.getByRole('button', { name: 'Start' });
  for (let i = 0; i < 15 && !(await start.evaluate((e) => e === document.activeElement)); i++)
    await run.page.keyboard.press('Tab');
  await expect(start).toBeFocused();
  await run.page.keyboard.press('Enter');
  await expect(run.page.locator('.file-row', { hasText: 'keys.png' })).toContainText('Done', {
    timeout: 20_000,
  });
  expect(existsSync(join(dir, 'keys.jpg'))).toBe(true);
});

test('E-A11Y-03 dialogs keep focus inside, close with Escape, and give focus back', async () => {
  await addFiles(run, [copy('gradient.png', 'dlg.png')]);
  await run.page.getByLabel('Target format for dlg.png').selectOption('jpg');
  const gear = run.page.getByRole('button', { name: 'Options for dlg.png' });
  await gear.focus();
  await run.page.keyboard.press('Enter');
  const dialog = run.page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 25; i++) {
    await run.page.keyboard.press('Tab');
    const inside = await dialog.evaluate((d) => d.contains(document.activeElement));
    expect(inside, `focus left the dialog after ${i + 1} Tabs`).toBe(true);
  }
  await run.page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(gear).toBeFocused();
});

test('E-A11Y-04 progress and completion are announced through a live region', async () => {
  const live = run.page.locator('[aria-live="polite"]');
  await expect(live).toHaveCount(1);
  await addFiles(run, [copy('gradient.png', 'say.png')]);
  await run.page.getByLabel('Target format for say.png').selectOption('webp');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(live).toContainText(/1 (file )?(finished|done)/i, { timeout: 20_000 });
});

test('E-A11Y-05 with reduced motion, nothing animates longer than a fade', async () => {
  await run.page.emulateMedia({ reducedMotion: 'reduce' });
  await addFiles(run, [copy('gradient.png', 'calm.png')]);
  for (const screen of SCREENS) {
    await run.page.getByRole('button', { name: screen, exact: true }).click();
    const longest = await run.page.evaluate(() => {
      const ms = (v: string) =>
        Math.max(
          0,
          ...v.split(',').map((s) => parseFloat(s) * (s.trim().endsWith('ms') ? 1 : 1000)),
        );
      let max = 0;
      for (const el of document.querySelectorAll('*')) {
        const cs = getComputedStyle(el);
        max = Math.max(max, ms(cs.animationDuration), ms(cs.transitionDuration));
      }
      return max;
    });
    expect(longest, screen).toBeLessThanOrEqual(150);
  }
});

function luminance(hex: string): number {
  const v = hex.replace('#', '');
  const full = v.length === 3 ? [...v].map((c) => c + c).join('') : v;
  const [r, g, b] = [0, 2, 4].map((i) => {
    const c = Number.parseInt(full.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (r ?? 0) + 0.7152 * (g ?? 0) + 0.0722 * (b ?? 0);
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return ((x ?? 0) + 0.05) / ((y ?? 0) + 0.05);
}

test('E-A11Y-06 text contrast is at least 4.5:1 in the light and dark themes', async () => {
  const pairs: [string, string][] = [
    ['--text', '--bg'],
    ['--text', '--bg-sidebar'],
    ['--text', '--bg-raised'],
    ['--text', '--bg-hover'],
    ['--text', '--bg-selected'],
    ['--text-muted', '--bg'],
    ['--text-muted', '--bg-sidebar'],
    ['--text-muted', '--bg-raised'],
    ['--accent-text', '--accent'],
    ['--danger', '--bg'],
    ['--warning', '--bg'],
    ['--success', '--bg'],
    ['--accent', '--bg'],
  ];
  for (const theme of ['light', 'dark'] as const) {
    await run.page.getByRole('button', { name: 'Settings' }).click();
    await run.page.getByLabel('Theme').selectOption(theme);
    await expect(run.page.locator('html')).toHaveClass(new RegExp(`theme-${theme}`));
    const vars = await run.page.evaluate(
      (names) => {
        const cs = getComputedStyle(document.documentElement);
        return Object.fromEntries(names.map((n) => [n, cs.getPropertyValue(n).trim()]));
      },
      [...new Set(pairs.flat())],
    );
    for (const [fg, bg] of pairs) {
      const ratio = contrast(vars[fg] ?? '#000', vars[bg] ?? '#000');
      expect(ratio, `${theme}: ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  }
});

test('E-A11Y-07 at 800×600 and at 200% zoom nothing is clipped or overlapping', async () => {
  await addFiles(run, [copy('gradient.png', 'a-file-with-a-rather-long-name-for-layout.png')]);
  for (const zoom of [1, 2]) {
    await run.app.evaluate(({ BrowserWindow }, z) => {
      const win = BrowserWindow.getAllWindows().find((w) => w.isVisible());
      win?.setContentSize(800, 600);
      win?.webContents.setZoomFactor(z);
    }, zoom);
    await run.page.waitForTimeout(300);
    for (const screen of SCREENS) {
      await run.page.getByRole('button', { name: screen, exact: true }).click();
      const problems = await run.page.evaluate(() => {
        const found: string[] = [];
        const width = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth > width + 1)
          found.push(`page scrolls sideways (${document.documentElement.scrollWidth} > ${width})`);
        const els = [
          ...document.querySelectorAll<HTMLElement>(
            'button, select, input, textarea, h1, h2, label',
          ),
        ].filter((e) => {
          const r = e.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && !e.closest('dialog:not([open]), .visually-hidden');
        });
        const name = (e: HTMLElement) =>
          `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 30)}"`;
        for (const e of els) {
          const r = e.getBoundingClientRect();
          if (r.left < -1 || r.right > width + 1) found.push(`${name(e)} is cut off`);
        }
        for (let i = 0; i < els.length; i++)
          for (let j = i + 1; j < els.length; j++) {
            const a = els[i] as HTMLElement;
            const b = els[j] as HTMLElement;
            if (a.contains(b) || b.contains(a)) continue;
            if (a.tagName === 'LABEL' || b.tagName === 'LABEL') {
              // A label wrapping or naming the control is fine.
              const l = (a.tagName === 'LABEL' ? a : b) as HTMLLabelElement;
              const c = a.tagName === 'LABEL' ? b : a;
              if (l.control === c || l.contains(c)) continue;
            }
            const p = a.getBoundingClientRect();
            const q = b.getBoundingClientRect();
            const w = Math.min(p.right, q.right) - Math.max(p.left, q.left);
            const h = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top);
            if (w > 2 && h > 2) found.push(`${name(a)} overlaps ${name(b)}`);
          }
        return found;
      });
      expect(problems, `${screen} at ${zoom * 100}%`).toEqual([]);
    }
  }
});

test('E-UI-01 a very long file name is cut with an ellipsis and stays available in full', async () => {
  const long = `${'very-long-name-'.repeat(12)}end.png`;
  await addFiles(run, [copy('gradient.png', long)]);
  const name = run.page.locator('.file-row .file-name').first();
  await expect(name).toHaveText(long);
  const box = await name.evaluate((e) => ({
    cut: e.scrollWidth > e.clientWidth,
    overflow: getComputedStyle(e).textOverflow,
    title: e.getAttribute('title'),
  }));
  expect(box.cut).toBe(true);
  expect(box.overflow).toBe('ellipsis');
  // The full path is the hover text (and the accessible description).
  expect(box.title).toBe(join(dir, long));
});

test('E-UI-02 each screen looks as recorded, light and dark, empty and with files', async () => {
  test.skip(
    process.env.CI === 'true',
    'screenshots depend on the machine fonts; baselines are recorded on the development machine',
  );
  await run.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()
      .find((w) => w.isVisible())
      ?.setContentSize(1100, 720);
  });
  const files: Record<string, string[]> = {
    Convert: [copy('gradient.png', 'shot.png'), copy('tone.wav')],
    Compress: [copy('photo.jpg', 'small.jpg'), copy('tone.wav', 'song.wav')],
    'PDF tools': [copy('text.pdf', 'one.pdf'), copy('mixed.pdf', 'two.pdf')],
  };
  for (const filled of [false, true]) {
    for (const screen of ['Convert', 'Compress', 'PDF tools'] as const) {
      await run.page.getByRole('button', { name: screen, exact: true }).click();
      if (filled) await addFiles(run, files[screen] ?? []);
      if (filled && screen === 'PDF tools')
        await run.page.getByRole('checkbox', { name: 'Show and arrange pages' }).check();
      for (const theme of ['light', 'dark'] as const) {
        await run.page.getByRole('button', { name: 'Settings' }).click();
        await run.page.getByLabel('Theme').selectOption(theme);
        await run.page.getByRole('button', { name: screen, exact: true }).click();
        // The pictures of the pages arrive a moment after the list.
        if (filled && screen === 'PDF tools')
          await expect(run.page.locator('.page-thumbnail img')).toHaveCount(6);
        await expect(run.page).toHaveScreenshot(
          `${screen.replace(' ', '-').toLowerCase()}-${theme}-${filled ? 'files' : 'empty'}.png`,
          { maxDiffPixelRatio: 0.01, animations: 'disabled' },
        );
      }
    }
  }
});

test('E-A11Y-08 a file that finishes before the screen saw it running is still announced', async () => {
  // Job updates are applied together every 100 ms. Stretch that wait so that all updates of a
  // quick conversion arrive at once, as they do when it takes less than 100 ms.
  await run.page.evaluate(() => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((fn: () => void, ms?: number) =>
      real(fn, ms === 100 ? 3000 : ms)) as typeof window.setTimeout;
  });
  const live = run.page.locator('[aria-live="polite"]');
  await addFiles(run, [copy('gradient.png', 'quick.png')]);
  await run.page.getByLabel('Target format for quick.png').selectOption('webp');
  await run.page.getByRole('button', { name: 'Start' }).click();
  await expect(run.page.getByRole('button', { name: 'Show in folder' })).toBeVisible({
    timeout: 20_000,
  });
  await expect(live).toContainText(/1 (file )?(finished|done)/i);
});
