// Parses ffmpeg's `-progress pipe:1` output (key=value lines) into fractions.
export interface ProgressParser {
  push(chunk: string): void;
}

/**
 * `duration` in seconds; null or 0 means indeterminate. With `pass` set, pass 1 covers 0–0.5 and
 * pass 2 covers 0.5–1.
 */
export function progressParser(
  duration: number | null,
  report: (fraction: number | null, note?: string) => void,
  pass?: { index: 1 | 2; of: 2 },
): ProgressParser {
  let buffer = '';
  const note = pass ? `pass ${pass.index} of ${pass.of}` : undefined;
  const scale = (f: number) => (pass ? (pass.index - 1) / 2 + f / 2 : f);
  const handle = (line: string) => {
    const eq = line.indexOf('=');
    if (eq < 0) return;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key === 'out_time_us' || key === 'out_time_ms') {
      // ffmpeg reports out_time_ms in microseconds too (a historical quirk).
      const us = Number(value);
      if (!duration || duration <= 0 || !Number.isFinite(us) || value === 'N/A') {
        report(null, note);
        return;
      }
      report(scale(Math.min(1, Math.max(0, us / (duration * 1e6)))), note);
    } else if (key === 'progress' && value === 'end') {
      report(scale(1), note);
    }
  };
  return {
    push(chunk) {
      buffer += chunk;
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        handle(buffer.slice(0, nl).replace(/\r$/, ''));
        buffer = buffer.slice(nl + 1);
        nl = buffer.indexOf('\n');
      }
      if (buffer.length > 4096) buffer = '';
    },
  };
}
