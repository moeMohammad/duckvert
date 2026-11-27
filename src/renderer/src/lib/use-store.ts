import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { Store } from './store.ts';

/** Read a slice of a store; the component re-renders only when the slice changes. */
export function useStore<T, S>(
  store: Store<T>,
  select: (state: T) => S,
  equal: (a: S, b: S) => boolean = Object.is,
): S {
  const cache = useRef<{ state: T; value: S } | null>(null);
  const getSnapshot = useCallback(() => {
    const state = store.get();
    const c = cache.current;
    if (c && c.state === state) return c.value;
    const value = select(state);
    if (c && equal(c.value, value)) {
      cache.current = { state, value: c.value };
      return c.value;
    }
    cache.current = { state, value };
    return value;
  }, [store, select, equal]);
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
