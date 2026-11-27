// XML ↔ tree with fast-xml-parser. Attributes are "@_name", text is "#text". A document type
// declaration with entities is refused outright: that removes entity-expansion attacks.
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { ConvertError, type Warning } from '../../shared/jobs.ts';

const NAME = /^[A-Za-z_][\w.-]*(:[A-Za-z_][\w.-]*)?$/;

export function readXml(text: string, rootName = 'rows', rowName = 'row'): unknown {
  if (/<!ENTITY/i.test(text))
    throw new ConvertError('input-corrupt', 'XML files that declare entities are not accepted.');
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    parseTagValue: false,
    parseAttributeValue: false,
    trimValues: true,
    processEntities: true,
    htmlEntities: false,
    ignoreDeclaration: true,
    ignorePiTags: true,
    removeNSPrefix: false,
  });
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(text, true) as Record<string, unknown>;
  } catch (err) {
    throw new ConvertError(
      'input-corrupt',
      `The XML is not well-formed: ${(err as Error).message}`,
    );
  }
  const keys = Object.keys(doc).filter((k) => !k.startsWith('?') && k !== '#text');
  const root = keys[0];
  if (root === undefined) return null;
  const content = typed(doc[root]);
  // Duckvert's own list layout (<rows><row>…</row></rows>) comes back as the list it was.
  if (root === rootName) {
    if (content === '' || content === null) return [];
    if (typeof content === 'object' && !Array.isArray(content)) {
      const c = content as Record<string, unknown>;
      const ks = Object.keys(c);
      if (ks.length === 1 && ks[0] === rowName) {
        const rows = c[rowName];
        return Array.isArray(rows) ? rows : [rows];
      }
    }
    return content;
  }
  return { [root]: content };
}

/** Text values that are exactly a number or boolean become one; anything else stays text. */
function typed(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(typed);
  if (typeof v === 'object' && v !== null) {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = typed(x);
    return o;
  }
  if (typeof v !== 'string') return v;
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?(0|[1-9]\d{0,14})(\.\d{1,15})?$/.test(v)) {
    const n = Number(v);
    if (String(n) === v) return n;
  }
  return v;
}

function sanitiseNames(v: unknown, changed: { n: number }): unknown {
  if (Array.isArray(v)) return v.map((x) => sanitiseNames(x, changed));
  if (typeof v !== 'object' || v === null) return v;
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) {
    let key = k;
    if (!k.startsWith('@_') && k !== '#text' && !NAME.test(k)) {
      key = k.replace(/[^\w.-]/g, '_');
      if (!/^[A-Za-z_]/.test(key)) key = `_${key}`;
      changed.n++;
    }
    o[key] = sanitiseNames(x, changed);
  }
  return o;
}

export function writeXml(
  value: unknown,
  o: { root: string; row: string; indent: number },
  warnings: Warning[],
): string {
  if (!NAME.test(o.root) || !NAME.test(o.row))
    throw new ConvertError('unsupported-route', 'The element names are not valid XML names.');
  const changed = { n: 0 };
  const clean = sanitiseNames(value, changed);
  if (changed.n > 0) {
    warnings.push({
      code: 'xml-names-sanitised',
      message: `${changed.n} field name${changed.n === 1 ? ' was' : 's were'} changed to be valid XML.`,
    });
  }
  const body = Array.isArray(clean)
    ? { [o.row]: clean }
    : typeof clean === 'object' && clean !== null
      ? clean
      : { '#text': clean };
  const builder = new XMLBuilder({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    textNodeName: '#text',
    format: o.indent > 0,
    indentBy: ' '.repeat(o.indent),
    suppressEmptyNode: false,
    processEntities: true,
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n${builder.build({ [o.root]: body })}${o.indent > 0 ? '' : '\n'}`;
}
