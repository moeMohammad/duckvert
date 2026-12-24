// The converters that use sharp. `npm run test:integration:wasm` runs only these, because
// forcing sharp onto its WebAssembly build changes nothing for the others (ffmpeg, LibreOffice,
// text and data). P-WSM-01 checks this list against the runners' imports.
export const SHARP_CONVERTERS: readonly string[] = [
  'image',
  'pdf-compress',
  'pdf-from-images',
  'pdf-to-images',
];

/** Set by force-sharp-wasm.ts. */
export const SHARP_ONLY = process.env.DUCKVERT_TEST_SHARP_ONLY === '1';
