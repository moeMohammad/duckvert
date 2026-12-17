// The update status from main (update:event), shown by the banner and in Settings.
import type { UpdateStatus } from '../../../shared/update.ts';
import { createStore } from '../lib/store.ts';

export function createUpdateStore() {
  return createStore<UpdateStatus | null>(null);
}
