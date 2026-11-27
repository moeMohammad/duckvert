// Screen-reader announcements through one polite live region.
import { createStore } from './store.ts';

export const announcements = createStore<{ text: string; n: number }>({ text: '', n: 0 });

export function announce(text: string): void {
  announcements.set((a) => ({ text, n: a.n + 1 }));
}
