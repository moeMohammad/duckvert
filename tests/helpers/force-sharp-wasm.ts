// `node --import ./tests/helpers/force-sharp-wasm.ts` makes sharp use its WebAssembly build,
// as the app's worker does on Linux, so the integration suite can cover that path in Node.
import { installNativeHook } from '../../src/worker/native-hook.ts';

installNativeHook('linux', 'test');
