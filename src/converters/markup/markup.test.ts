import assert from 'node:assert/strict';
import { test } from 'node:test';
import { OUTPUT_CSP } from '../lib/html.ts';
import { htmlDocument, offlineHtml, renderMarkdown } from './render.ts';
import { pageSetup } from './run.ts';

test('U-MRK-01 task lists become disabled checkboxes; GitHub extensions can be turned off', () => {
  const on = renderMarkdown('- [ ] open\n- [x] done\n- not [x] a task\n\n| a |\n|---|\n| 1 |\n', {
    gfm: true,
  });
  assert.match(on, /<li class="task-list-item"><input type="checkbox" disabled> open<\/li>/);
  assert.match(on, /<input type="checkbox" disabled checked> done/);
  assert.match(on, /<li>not \[x\] a task<\/li>/);
  assert.match(on, /<table>/);
  const off = renderMarkdown('- [ ] open\n\n| a |\n|---|\n| 1 |\n\n~~gone~~ https://x.org\n', {
    gfm: false,
  });
  assert.doesNotMatch(off, /checkbox|<table>|<s>|<a /);
});

test('U-MRK-02 raw HTML in Markdown is escaped; the page forbids scripts and escapes its title', () => {
  const body = renderMarkdown('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n', {
    gfm: true,
  });
  assert.doesNotMatch(body, /<script|<img/);
  assert.match(body, /&lt;script&gt;/);
  const page = htmlDocument(body, { title: '</title><script>x</script>', stylesheet: true });
  assert.ok(page.includes(`content="${OUTPUT_CSP}"`));
  assert.match(OUTPUT_CSP, /default-src 'none'/);
  assert.doesNotMatch(OUTPUT_CSP, /script-src/);
  assert.doesNotMatch(page, /<title><\/title><script>/);
  assert.match(page, /<style>/);
  assert.doesNotMatch(htmlDocument(body, { title: 't', stylesheet: false }), /<style>/);
});

test('U-MRK-03 HTML for LibreOffice loses every URL to another machine, and only those', () => {
  const base = 'file:///home/u/docs/';
  const html = [
    '<html><head><base href="http://evil.example/"><link rel="stylesheet" href="https://cdn.example/a.css">',
    '<style>@import "http://x.example/i.css"; p { background: url(//y.example/b.png) }</style></head>',
    '<body><img src="http://127.0.0.1:9/a.png"><img src=//host/b.png><img srcset="https://a/1.png 1x, https://a/2.png 2x">',
    '<img src="&#104;ttp://encoded.example/c.png"><img src="ht&#x74;p&colon;//hex.example/d.png">',
    '<img alt="a>b" src="http://quoted.example/e.png"><iframe src="https://frame.example/"></iframe>',
    '<p style="background:url(http://style.example/f.png)">x</p><img src="\\\\server\\share\\g.png">',
    '<img src="file://server/share/h.png"><img src="file:///home/u/docs/ok.png"><img src="pic.png">',
    '<a href="https://example.org/read-more">link</a> Visit https://example.org in text.</body></html>',
  ].join('\n');
  const out = offlineHtml(html, base);
  for (const host of [
    'evil.example',
    'cdn.example',
    'x.example',
    'y.example',
    '127.0.0.1',
    '//host',
    'https://a/',
    'encoded.example',
    'hex.example',
    'quoted.example',
    'frame.example',
    'style.example',
    'share',
  ])
    assert.ok(!out.includes(host), `${host} survived:\n${out}`);
  assert.ok(out.includes('file:///home/u/docs/ok.png'));
  assert.ok(out.includes('src="pic.png"'));
  assert.ok(out.includes('<a href="https://example.org/read-more">'), 'a link stays');
  assert.ok(out.includes('Visit https://example.org in text.'), 'text stays');
  assert.equal(out.match(/<base /g)?.length, 1);
  assert.ok(out.includes(`<head><base href="${base}">`));
  assert.ok(offlineHtml('<p>x</p>', base).startsWith(`<base href="${base}">`));
});

test('U-MRK-04 page options map to the print page setup', () => {
  assert.deepEqual(pageSetup({}), {
    pageSize: 'A4',
    landscape: false,
    marginMm: 20,
    printBackground: true,
  });
  assert.deepEqual(
    pageSetup({ pageSize: 'Letter', margins: 'none', landscape: true, printBackground: false }),
    {
      pageSize: 'Letter',
      landscape: true,
      marginMm: 0,
      printBackground: false,
    },
  );
  assert.equal(pageSetup({ margins: 'wide' }).marginMm, 30);
  assert.equal(pageSetup({ pageSize: 'B0' }).pageSize, 'A4');
});
