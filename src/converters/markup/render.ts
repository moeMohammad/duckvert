// Markdown → HTML with markdown-it, plus the page around it. Raw HTML in Markdown is escaped
// (markdown-it `html: false`), so a <script> in the source is shown as text and never runs.
import MarkdownIt, { type StateCore } from 'markdown-it';

export interface MarkdownOptions {
  /** Tables, strikethrough, bare links and task lists. */
  gfm: boolean;
}

/** `- [ ] item` and `- [x] item` become disabled checkboxes. markdown-it has no task lists. */
function taskLists(state: StateCore): void {
  const tokens = state.tokens;
  for (let i = 2; i < tokens.length; i++) {
    const inline = tokens[i];
    const para = tokens[i - 1];
    const item = tokens[i - 2];
    if (inline?.type !== 'inline' || para?.type !== 'paragraph_open') continue;
    if (item?.type !== 'list_item_open') continue;
    const first = inline.children?.[0];
    if (first?.type !== 'text') continue;
    const m = /^\[([ xX])\](?:[ \t]+|$)/.exec(first.content);
    if (!m) continue;
    first.content = first.content.slice(m[0].length);
    const box = new state.Token('html_inline', '', 0);
    box.content = `<input type="checkbox" disabled${m[1] === ' ' ? '' : ' checked'}> `;
    inline.children?.unshift(box);
    item.attrJoin('class', 'task-list-item');
  }
}

export function renderMarkdown(text: string, o: MarkdownOptions): string {
  const md = new MarkdownIt('default', { html: false, linkify: o.gfm, typographer: false });
  if (o.gfm) md.core.ruler.push('duckvert_task_lists', taskLists);
  else md.disable(['table', 'strikethrough']);
  return md.render(text);
}

/** Readable defaults, close to how code hosts show Markdown, and sensible on paper. */
export const STYLESHEET = `:root { color-scheme: light; }
body { font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Noto Sans Arabic", "Noto Sans CJK SC", sans-serif; color: #1f2328; max-width: 46rem; margin: 2rem auto; padding: 0 1rem; overflow-wrap: break-word; }
h1, h2 { border-bottom: 1px solid #d1d9e0; padding-bottom: .3em; }
h1, h2, h3, h4 { line-height: 1.25; margin: 1.5em 0 .6em; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace; font-size: .9em; }
code { background: #eff2f5; padding: .1em .3em; border-radius: 4px; }
pre { background: #f6f8fa; padding: 1em; overflow: auto; border-radius: 6px; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; margin: 1em 0; }
th, td { border: 1px solid #d1d9e0; padding: .3em .7em; }
th { background: #f6f8fa; }
blockquote { margin: 0; padding: 0 1em; color: #59636e; border-left: .25em solid #d1d9e0; }
img { max-width: 100%; }
hr { border: 0; border-top: 1px solid #d1d9e0; }
li.task-list-item { list-style: none; }
li.task-list-item input { margin: 0 .4em 0 -1.4em; }
@media print { body { margin: 0; max-width: none; } pre { white-space: pre-wrap; } }
`;

/**
 * Scripts can never run in the page Duckvert writes, even if a browser opens it: the policy
 * allows images and inline styles only.
 */
export const OUTPUT_CSP =
  "default-src 'none'; img-src * data: file:; style-src 'unsafe-inline'; font-src data: file:";

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

export function htmlDocument(
  body: string,
  o: { title: string; stylesheet: boolean; baseHref?: string },
): string {
  return [
    '<!doctype html>',
    '<html>',
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${OUTPUT_CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    ...(o.baseHref ? [`<base href="${escapeHtml(o.baseHref)}">`] : []),
    `<title>${escapeHtml(o.title)}</title>`,
    ...(o.stylesheet ? [`<style>\n${STYLESHEET}</style>`] : []),
    '</head>',
    '<body>',
    body.trimEnd(),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

// A URL with an authority (`//host`, `scheme://host`) or a Windows network path (`\\host`).
const REMOTE = /(?<![\w.+\-/:\\])(?:[a-z][a-z0-9+.-]*:)?(?:\/\/|\\\\)[^\s"'<>)]*/gi;

function neutralise(text: string): string {
  // file:/// has an empty host and stays; file://server/share does not.
  return text.replace(REMOTE, (m) => (/^file:\/\/\//i.test(m) ? m : 'about:blank'));
}

export function decodeCharRefs(tag: string): string {
  return tag
    .replace(/&#x([0-9a-f]+);?/gi, (_, h: string) => String.fromCodePoint(Number.parseInt(h, 16)))
    .replace(/&#(\d+);?/g, (_, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&(colon|sol|bsol|period|lpar|rpar);/gi, (_, n: string) => {
      const map: Record<string, string> = {
        colon: ':',
        sol: '/',
        bsol: '\\',
        period: '.',
        lpar: '(',
        rpar: ')',
      };
      return map[n.toLowerCase()] ?? '';
    })
    .replace(/[\t\n\r]/g, ' ');
}

/**
 * HTML for LibreOffice, which fetches what a page links to. Every URL that names another
 * machine is replaced in tags and style sheets; a link's own `href` is kept, since following
 * it is the reader's choice and LibreOffice does not fetch it. Existing <base> tags go, and
 * `baseHref` makes relative images resolve against the source's folder. The app's profile
 * blocks HTTP, HTTPS and FTP as well (S-16); this also covers `\\server` paths, which it does not.
 */
export function offlineHtml(html: string, baseHref: string): string {
  let out = html.replace(/<base\b[^>]*>/gi, '');
  out = out.replace(
    /(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi,
    (_, open: string, css: string, close: string) => `${open}${neutralise(css)}${close}`,
  );
  // Quote-aware, so a `>` inside an attribute value does not end the tag early.
  out = out.replace(/<([a-zA-Z][\w:-]*)\b(?:[^>"']|"[^"]*"|'[^']*')*>/g, (tag, name: string) => {
    const decoded = decodeCharRefs(tag);
    if (!/^(a|area)$/i.test(name)) return neutralise(decoded);
    const kept: string[] = [];
    const masked = decoded.replace(
      /(\shref\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/gi,
      (_, a: string, v: string) => {
        kept.push(v);
        return `${a}\uE000${kept.length - 1}\uE000`;
      },
    );
    return neutralise(masked).replace(
      /\uE000(\d+)\uE000/g,
      (_, i: string) => kept[Number(i)] ?? '""',
    );
  });
  const base = `<base href="${escapeHtml(baseHref)}">`;
  if (/<head\b[^>]*>/i.test(out)) return out.replace(/<head\b[^>]*>/i, (h) => `${h}${base}`);
  return `${base}${out}`;
}
