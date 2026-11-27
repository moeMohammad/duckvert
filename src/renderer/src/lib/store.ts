// A small store for React's useSyncExternalStore: state lives outside components, components
// subscribe to the slice they need and re-render only when that slice changes.
export interface Store<T> {
  get(): T;
  set(next: T | ((current: T) => T)): void;
  subscribe(listener: () => void): () => void;
}

export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      const value = typeof next === 'function' ? (next as (c: T) => T)(state) : next;
      if (Object.is(value, state)) return;
      state = value;
      for (const l of [...listeners]) l();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * Subscribe to a derived value; `listener` runs only when `select(state)` changes (by Object.is,
 * or by `equal` when given).
 */
export function watch<T, S>(
  store: Store<T>,
  select: (state: T) => S,
  listener: (value: S) => void,
  equal: (a: S, b: S) => boolean = Object.is,
): () => void {
  let last = select(store.get());
  return store.subscribe(() => {
    const next = select(store.get());
    if (equal(last, next)) return;
    last = next;
    listener(next);
  });
}
