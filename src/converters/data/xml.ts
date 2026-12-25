// XML ↔ tree with fast-xml-parser. Attributes are "@_name", text is "#text". A document type
// declaration with entities is refused outright: that removes entity-expansion attacks.
import { XMLBuilder, XMLParser } from 'fast-xml-parser';
import { ConvertError, type Warning } from '../../shared/jobs.ts';

// XML 1.0 names, without the colon (it separates a prefix) and the characters past U+FFFF.
const NAME_START =
  'A-Za-z_\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u02FF\\u0370-\\u037D\\u037F-\\u1FFF\\u200C\\u200D\\u2070-\\u218F\\u2C00-\\u2FEF\\u3001-\\uD7FF\\uF900-\\uFDCF\\uFDF0-\\uFFFD';
const NAME_CHAR = `${NAME_START}\\d.\\u00B7\\u0300-\\u036F\\u203F\\u2040-`;
const NAME = new RegExp(`^[${NAME_START}][${NAME_CHAR}]*(:[${NAME_START}][${NAME_CHAR}]*)?$`);
const STARTS_NAME = new RegExp(`^[${NAME_START}]`);
const NOT_NAME_CHAR = new RegExp(`[^${NAME_CHAR}]`, 'gu');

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

function collectNames(v: unknown, names: Set<string>): void {
  if (typeof v !== 'object' || v === null) return;
  if (Array.isArray(v)) for (const x of v) collectNames(x, names);
  else
    for (const [k, x] of Object.entries(v)) {
      names.add(k);
      collectNames(x, names);
    }
}

/**
 * An XML name for every field name that is not one. The whole document shares the map, so a field
 * has the same element name in every row, and two fields never get the same one.
 */
function safeNames(value: unknown): Map<string, string> {
  const names = new Set<string>();
  collectNames(value, names);
  const safe = new Map<string, string>();
  for (const name of [...names]) {
    if (name.startsWith('@_') || name === '#text' || NAME.test(name)) continue;
    const cleaned = name.replace(NOT_NAME_CHAR, '_');
    const base = STARTS_NAME.test(cleaned) ? cleaned : `_${cleaned}`;
    let free = base;
    for (let n = 2; names.has(free); n++) free = `${base}_${n}`;
    names.add(free);
    safe.set(name, free);
  }
  return safe;
}

function renameFields(v: unknown, safe: Map<string, string>): unknown {
  if (Array.isArray(v)) return v.map((x) => renameFields(x, safe));
  if (typeof v !== 'object' || v === null) return v;
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v)) o[safe.get(k) ?? k] = renameFields(x, safe);
  return o;
}

export function writeXml(
  value: unknown,
  o: { root: string; row: string; indent: number },
  warnings: Warning[],
): string {
  if (!NAME.test(o.root) || !NAME.test(o.row))
    throw new ConvertError('unsupported-route', 'The element names are not valid XML names.');
  const safe = safeNames(value);
  const clean = safe.size === 0 ? value : renameFields(value, safe);
  if (safe.size > 0) {
    warnings.push({
      code: 'xml-names-sanitised',
      message: `${safe.size} field name${safe.size === 1 ? ' was' : 's were'} changed to be valid XML.`,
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
