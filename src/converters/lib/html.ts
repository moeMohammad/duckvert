// What every page Duckvert writes has in common (markup and CSV → PDF).

/**
 * Scripts can never run in the page Duckvert writes, even if a browser opens it: the policy
 * allows images and inline styles only.
 */
export const OUTPUT_CSP =
  "default-src 'none'; img-src * data: file:; style-src 'unsafe-inline'; font-src data: file:";

export const SANS_FONTS =
  'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Arabic", "Noto Sans CJK SC", sans-serif';

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
