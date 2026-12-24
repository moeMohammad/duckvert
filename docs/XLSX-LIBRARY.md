# In-house ZIP and XLSX library

**Decision (2026-11-27):** Duckvert reads and writes XLSX with its own code. No spreadsheet
package (exceljs, SheetJS) and no ZIP package (jszip, yauzl, archiver) is used, and XLSX
data conversions do not need LibreOffice.

This document is the build specification for that code. It is complete enough to implement
from without reading the OOXML or ZIP standards, and it is the place to record anything
learned from real files.

## 1. Scope

An XLSX file is a ZIP archive containing XML files ("parts"). The library has two layers:

| Module | File | Size | Depends on |
|---|---|---|---|
| ZIP reader and writer | `src/converters/lib/zip.ts` | about 200 lines | `node:fs`, `node:zlib` |
| XLSX reader and writer | `src/converters/data/xlsx.ts` | about 400 lines | `zip.ts`, `fast-xml-parser` (already shipped) |

It exists for one purpose: moving **cell values** between XLSX and the other data formats
(CSV, TSV, JSON, YAML, XML) in the `data` converter.

| In scope | Out of scope |
|---|---|
| Read text, numbers, booleans, dates, formula results | Formatting, fonts, colours, column widths |
| Read one sheet or all sheets | Charts, images, comments, pivot tables |
| Write one or more plain sheets | Writing formulas or styled cells |
| Files from Excel, LibreOffice, Google Sheets | Password-protected workbooks |
| | Legacy `.xls`, `.xlsb`, `.ods` (these use the `office` converter) |

Rendering a workbook (XLSX → PDF) is a layout job and stays with LibreOffice.

## 2. Public interface

```ts
// src/converters/lib/zip.ts
export interface ZipEntry { name: string; compressedSize: number; size: number; method: 0 | 8 }
export interface ZipArchive {
  entries: ZipEntry[];
  has(name: string): boolean;
  read(name: string): Promise<Buffer>;   // inflated bytes
  close(): Promise<void>;
}
export function openZip(file: string): Promise<ZipArchive>;
export function writeZip(file: string, parts: { name: string; data: Buffer }[]): Promise<void>;

// src/converters/data/xlsx.ts
export type Cell = string | number | boolean | null;
export interface Sheet { name: string; rows: Cell[][] }
export function readXlsx(
  file: string,
  opts: { sheet: 'first' | 'all' | string },      // a string selects a sheet by name
): Promise<{ sheets: Sheet[]; warnings: Warning[] }>;
export function writeXlsx(file: string, sheets: Sheet[]): Promise<{ warnings: Warning[] }>;
```

Failures throw `ConvertError` with the codes in section 8. Both modules follow the runner
rules: inputs are opened read-only and output is written only where the caller says.

## 3. ZIP reader

All integers are little-endian.

### 3.1 Find the directory

1. Read the last `min(fileSize, 65,557)` bytes (22-byte record plus the largest possible comment).
2. Scan backwards for the end-of-central-directory signature `50 4B 05 06`.
3. Read the record:

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | Signature `0x06054b50` |
| 4 | 2 | Number of this disk |
| 6 | 2 | Disk where the directory starts |
| 8 | 2 | Entries on this disk |
| 10 | 2 | Total entries |
| 12 | 4 | Directory size in bytes |
| 16 | 4 | Directory offset from the start of the file |
| 20 | 2 | Comment length |

Reject the file if no signature is found, if either disk number is not 0, or if directory
offset plus size exceeds the file size.

### 3.2 Read the directory

Read `directory size` bytes at `directory offset`. Each entry starts with a 46-byte header:

| Offset | Size | Field |
|---|---|---|
| 0 | 4 | Signature `0x02014b50` |
| 8 | 2 | Flags (bit 0 = encrypted, bit 11 = name is UTF-8) |
| 10 | 2 | Method (0 = stored, 8 = deflate) |
| 16 | 4 | CRC-32 |
| 20 | 4 | Compressed size |
| 24 | 4 | Uncompressed size |
| 28 | 2 | Name length `n` |
| 30 | 2 | Extra field length `m` |
| 32 | 2 | Comment length `k` |
| 42 | 4 | Offset of the local header |

The name follows (`n` bytes), then `m + k` bytes to skip. Sizes and CRC are taken from the
directory, never from the local header, so archives written with data descriptors (flag
bit 3) work without special handling. Names are decoded as UTF-8.

### 3.3 Read an entry

1. At the local header offset, check signature `0x04034b50`, then read the name length at
   offset 26 and the extra length at offset 28. Data starts at `offset + 30 + nameLen + extraLen`.
   (The local extra length can differ from the directory's, so it must be read here.)
2. Read `compressedSize` bytes.
3. Method 0: use as is. Method 8: `zlib.inflateRaw` with `maxOutputLength` set to the
   declared uncompressed size.
4. Check that the length equals the declared size and `zlib.crc32(data)` equals the stored CRC.

### 3.4 Refusals

| Condition | Error |
|---|---|
| ZIP64: any size or offset equals `0xFFFFFFFF`, entry count equals `0xFFFF`, or signature `0x07064b50` is present | `too-large` |
| Flag bit 0 set on an entry being read | `input-unreadable` ("password-protected") |
| Method other than 0 or 8 | `input-corrupt` |
| Declared uncompressed size over the limit in section 7 | `too-large` |
| Inflated data longer than declared, wrong length, or wrong CRC | `input-corrupt` |
| More than 10,000 entries | `too-large` (as in sections 7 and 8) |
| Two entries with the same name | `input-corrupt` |
| An entry whose compressed size exceeds 1.2 × its size + 1 KB | `input-corrupt` (a lying header cannot make the reader take an unbounded amount) |

Entries are never extracted to disk, so path traversal in entry names cannot write
anywhere. Names are used only as lookup keys.

## 4. ZIP writer

For each part, in the order given:

1. Compress with `zlib.deflateRaw` (level 6). If the result is not smaller, store it (method 0).
2. Write a 30-byte local header, the name, then the data:

| Offset | Size | Value |
|---|---|---|
| 0 | 4 | `0x04034b50` |
| 4 | 2 | Version needed: 20 |
| 6 | 2 | Flags: `0x0800` (UTF-8 names) |
| 8 | 2 | Method |
| 10 | 2 | Time: 0 |
| 12 | 2 | Date: `0x0021` (1980-01-01) |
| 14 | 4 | CRC-32 of the uncompressed data |
| 18 | 4 | Compressed size |
| 22 | 4 | Uncompressed size |
| 26 | 2 | Name length |
| 28 | 2 | Extra length: 0 |

3. After all parts, write one 46-byte directory header per part (same values, plus
   "version made by" 20 at offset 4, and the local header offset at 42; unused fields zero),
   then the end-of-central-directory record from section 3.1 with a zero-length comment.

The fixed timestamp makes output byte-for-byte reproducible, which keeps tests simple. No
data descriptors are written. If any size would reach 4 GB or the entry count 65,535, fail
with `too-large`.

## 5. XLSX reader

### 5.1 XML parsing

All parts are parsed with `fast-xml-parser` using one shared configuration:

| Option | Value | Reason |
|---|---|---|
| `ignoreAttributes` | `false` | Cell references and types are attributes |
| `removeNSPrefix` | `true` | Accepts both the transitional and the strict OOXML namespaces |
| `parseTagValue`, `parseAttributeValue` | `false` | Keep everything as text; `007` must not become `7` |
| `trimValues` | `false` | Leading and trailing spaces in cells are data |
| `isArray` | always-array for `sheet`, `Relationship`, `si`, `r`, `row`, `c`, `xf`, `numFmt`, `mergeCell` | One-element lists must not collapse into an object |
| `processEntities` | `false` | The parser does not decode numeric references (`&#10;`); the library decodes the five XML entities and numeric references itself, in one place, so `&amp;#10;` also comes out right |

Before parsing, reject any part that contains `<!DOCTYPE` (`input-corrupt`). Workbooks never
need one, and refusing it removes entity-expansion attacks entirely.

### 5.2 Steps

1. **Signature check.** If the file begins with `D0 CF 11 E0`, it is a compound document:
   either a password-protected workbook or a legacy `.xls` with the wrong extension. Fail
   with `input-unreadable` and say which is likely.
2. **`xl/workbook.xml`.** Read `workbook/sheets/sheet` for each sheet's `name` and `r:id`
   (attribute `id` after prefix removal), in order. Read `workbook/workbookPr/@date1904`
   (`1` or `true` selects the 1904 date system). Sheets with `state="hidden"` are included.
3. **`xl/_rels/workbook.xml.rels`.** Map each relationship `Id` to its `Target`. Targets are
   relative to `xl/` unless they start with `/`. Keep only relationships whose `Type` ends
   in `/worksheet`; chart sheets and macro sheets are skipped with a warning.
4. **`xl/sharedStrings.xml`** (may be absent). Build an array from `sst/si`. An item's text
   is its `t`, or for rich text the concatenation of every `r/t`. Ignore `rPh` and
   `phoneticPr` (pronunciation hints). Decode `_xHHHH_` escapes (`_x000D_` → carriage return).
5. **`xl/styles.xml`** (may be absent). Build `isDate[styleIndex]`:
   - `styleSheet/numFmts/numFmt` gives custom formats: `numFmtId` → `formatCode`.
   - `styleSheet/cellXfs/xf[i]/@numFmtId` is the format of style `i`.
   - A format ID is a date if it is in 14–22, 27–36, 45–47 or 50–58, or if its custom
     format code is a date by the rule below.
6. **Each selected sheet part.** Walk `worksheet/sheetData/row/c` and place values (section 5.3).

**Date format rule.** From the format code remove, in order: quoted text (`"…"`), escaped
characters (a backslash and the character after it), and bracketed sections (`[Red]`,
`[$-409]`, `[>100]`) except the elapsed-time tokens `[h]`, `[hh]`, `[m]`, `[mm]`, `[s]`, `[ss]`.
The format is a date if what remains contains any of `d`, `m`, `y`, `h`, `s`
(case-insensitive). `General` and number formats such as `#,##0.00` contain none of them.

### 5.3 Cells

Position comes from the cell's `r` attribute (`BC12`): letters are a base-26 column number
(`A` = 0, `Z` = 25, `AA` = 26), digits are the 1-based row. If `r` is missing, the cell
follows the previous cell in its row; a row without `r` follows the previous row.

| `t` attribute | Content | Result |
|---|---|---|
| `s` | `v` = index | Shared string at that index |
| `inlineStr` | `is/t` or `is/r/t` | Text, built like a shared string |
| `str` | `v` | Text (a formula that returned text) |
| `b` | `v` = `0` or `1` | Boolean |
| `e` | `v` = `#DIV/0!` etc. | `null`; add one `cell-errors` warning per sheet with the count |
| `d` | `v` = ISO 8601 | Text as stored |
| `n` or absent, style is a date | `v` = serial number | ISO text (section 5.4) |
| `n` or absent, otherwise | `v` | `Number(v)` |
| any, no `v` and no `is` | — | `null` |

- A formula cell has an `f` element and a cached result in `v`. Read `v` by the rules
  above and ignore `f`. If a formula has no cached value, the cell is `null` and a
  `formulas-not-calculated` warning is added once.
- Merged cells need no handling: the value is stored in the top-left cell only.
- Each row array is as long as its last non-empty cell; the sheet has as many rows as the
  last non-empty row. Gaps are `null`.

### 5.4 Date serial numbers

A date is stored as days since an epoch, with the time of day as the fraction.

```
if date1904:  serial = serial + 1462
if serial < 60: serial = serial + 1        // Excel pretends 1900-02-29 existed
unixMs = round((serial − 25569) × 86,400,000 / 1000) × 1000     // nearest second
```

Serial 60 exactly (the non-existent 1900-02-29) is emitted as the text `1900-02-29`.
Format from the UTC fields of `new Date(unixMs)`; Excel dates carry no time zone.

| Stored value | Output |
|---|---|
| Whole number | `YYYY-MM-DD` |
| Between 0 and 1 (a time of day) | `HH:MM:SS` |
| Anything else | `YYYY-MM-DDTHH:MM:SS` |

A negative serial, or one beyond 9999-12-31, is returned as a plain number.

## 6. XLSX writer

`writeXlsx` produces `4 + sheets.length` parts, in this order. Each begins with
`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`.

**`[Content_Types].xml`**

```xml
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <!-- one per sheet -->
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>
```

**`_rels/.rels`**

```xml
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>
```

**`xl/workbook.xml`**

```xml
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"
          xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Sheet1" sheetId="1" r:id="rId1"/>   <!-- one per sheet -->
  </sheets>
</workbook>
```

**`xl/_rels/workbook.xml.rels`**

```xml
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>
```

**`xl/worksheets/sheetN.xml`**

```xml
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetData>
    <row r="1">
      <c r="A1" t="inlineStr"><is><t xml:space="preserve">name</t></is></c>
      <c r="B1"><v>42.5</v></c>
      <c r="C1" t="b"><v>1</v></c>
    </row>
  </sheetData>
</worksheet>
```

The XML is built by string concatenation (no XML library needed for writing), without the
indentation shown here.

| Value | Written as |
|---|---|
| `string` | `t="inlineStr"`. Escape `&`, `<`, `>`. Characters that XML 1.0 forbids (U+0000–U+0008, U+000B, U+000C, U+000E–U+001F) become `_xHHHH_`. Longer than 32,767 characters: truncate and add a `text-truncated` warning |
| finite `number` | `<v>` with `String(n)` |
| `NaN`, `Infinity` | Cell omitted |
| `boolean` | `t="b"`, `1` or `0` |
| `null` | Cell omitted |

Dates are not detected on write: an ISO date string is written as text. There is no styles
part, so every cell uses the default format.

**Sheet names.** Remove `\ / ? * [ ] :`, trim leading and trailing apostrophes and spaces,
cut to 31 characters, use `Sheet<N>` if empty, and add ` (2)`, ` (3)` to make names unique
without regard to case. Escape `&`, `<`, `>`, `"` in the attribute.

**Limits.** More than 1,048,576 rows or 16,384 columns in a sheet fails with `too-large`.

## 7. Limits

| Limit | Value | Why |
|---|---|---|
| Uncompressed size of one sheet part | 40 MB (about 600,000 cells) | The XML is parsed in memory. A 64.6 MB part (125,000 rows × 10 columns) peaked at 1.72 GB, over the worker's 1.5 GB budget |
| Uncompressed size of `sharedStrings.xml` | 40 MB | Same |
| Cells in one sheet after placement | 5,000,000 | A single stray cell at `XFD1048576` must not allocate a huge grid |
| ZIP entries | 10,000 | Sanity bound |

Beyond these the job fails with `too-large` and a message suggesting the file be split.
If real use hits the limit, the upgrade is a streaming tokenizer for the sheet part (its XML
is regular: `row`, `c`, `v`, `is`, `t`), which removes the 64 MB bound without a new dependency.

## 8. Errors and warnings

| Situation | Code | Message to the user |
|---|---|---|
| Not a ZIP, bad signature, bad CRC, missing `xl/workbook.xml` | `input-corrupt` | "This file is not a valid Excel workbook." |
| Compound-document signature, or encrypted entry | `input-unreadable` | "This workbook is password-protected or in the old .xls format." |
| Any limit in section 7, ZIP64 | `too-large` | "This workbook is too large to convert. Try splitting it." |
| Requested sheet name not found | `shape-mismatch` | "No sheet named '…' in this workbook." |

Warnings (job still succeeds): `cell-errors`, `formulas-not-calculated`,
`skipped-non-worksheet`, `text-truncated`.

## 9. How the data converter uses it

- **XLSX in.** `readXlsx` returns sheets as `Cell[][]`. With "first row is a header" on, the
  first row supplies column names (empty or duplicate names become `column_3`, `name_2`).
  With `sheet: 'all'`: tabular targets get one output per sheet (named after the sheet);
  tree targets get one object keyed by sheet name.
- **XLSX out.** The converter builds one `Sheet` (header row, then rows) and calls
  `writeXlsx`. Input from XLSX with several sheets keeps them as separate sheets.
- Number detection for CSV input happens before the writer, so CSV → XLSX writes real numbers.

## 10. Tests

Unit tests, no external engine needed (`node --test`):

| File | Covers |
|---|---|
| `zip.test.ts` | Round trip of stored and deflated entries; UTF-8 names; an archive with data descriptors; an archive with a comment; each refusal in 3.4 (hand-built byte fixtures); reproducible output (same input → same bytes) |
| `xlsx.test.ts` | Column-letter conversion; date rule over a table of format codes; serial conversion including 59, 60, 61, the 1904 system and time-only values; each cell type; missing `r` attributes; sparse sheets; rich text and `_xHHHH_` escapes; sheet-name cleaning; write → read equality |

Fixtures in `tests/fixtures/xlsx/`, each under 20 KB, committed (they cannot be generated
without the applications):

| Fixture | Saved by | Contains |
|---|---|---|
| `excel-basic.xlsx` | Excel | Text, numbers, booleans, dates, a formula, a merged range, an error cell |
| `excel-1904.xlsx` | Excel for Mac, 1904 system | Dates |
| `excel-strict.xlsx` | Excel, "Strict Open XML" | Same as basic |
| `libreoffice-basic.xlsx` | LibreOffice | Same as basic, plus two sheets |
| `gsheets-basic.xlsx` | Google Sheets export | Same as basic |
| `inline-strings.xlsx` | A script | Inline strings, rows and cells without `r` |

A real workbook from the user, saved by **Excel for iOS** (`AppVersion` 16.0300), is kept in
`tests/fixtures/local/excel-ios.xlsx`, git-ignored because it lists people's names. It has
shared strings only (no inline strings), numbers, eleven merged ranges, hyperlinks with
`TargetMode="External"` relationships, `x14ac:dyDescent` row attributes under
`mc:Ignorable`, `spans`, and rows of styled cells with no value. The reader returns every
value exactly as the sheet XML holds it, with no warnings (U-XLS-34). Hyperlinks are not read;
the cell text is the visible text.

Each fixture has an expected-values JSON file beside it. Integration test (skipped when
LibreOffice is absent): a file from `writeXlsx` converts to CSV through LibreOffice and the
values match. Manual check at M5: a written file opens in Excel without a repair prompt.

## 11. Not yet confirmed

None. Every open point below has been confirmed against real applications:

- **Excel opens Duckvert's written XLSX without a repair prompt:** confirmed on Microsoft Excel
  for Mac 16.118 with `people.csv` → `people.xlsx` (no `styles.xml`, `t="inlineStr"` cells):
  Excel opens it cleanly with no repair prompt and reads back every header, string, number and
  boolean value intact.
- **Excel basic, 1904 and Strict Open XML exports:** confirmed on Microsoft Excel for Mac 16.118
  (`excel-basic.xlsx`, `excel-1904.xlsx`, `excel-strict.xlsx`, U-XLS-26..28). In Strict Open XML
  mode (`conformance="strict"`), Excel writes dates as `t="d"` ISO 8601 strings (with fractional
  seconds on date-times, returned verbatim per section 5.3) and error cells as `t="e"`.
- **Google Sheets exports:** confirmed with a real Google Sheets `.xlsx` export
  (`gsheets-basic.xlsx`, U-XLS-29). Google Sheets uses only features supported by the reader
  (shared strings, numeric date serials with custom date formats, `t="b"`, formulas with cached
  `<v>`, merged ranges); note that Google Sheets exports formula error cells such as `=1/0` as
  `t="str"` (`#DIV/0!`) rather than `t="e"`, so they read as the text `#DIV/0!` with no
  `cell-errors` warning.

Confirmed at M5:

- `fast-xml-parser` keeps significant whitespace in `<t xml:space="preserve">` with
  `trimValues: false`, including whitespace-only text.
- Memory: refuted for 64 MB (1.72 GB peak); the limit is now 40 MB (section 7).
- LibreOffice's own XLSX output uses shared strings with rich runs, `t="e"` error cells with
  their formula, `t="b"` only for boolean-formatted cells, an empty styled `<c s="4"/>` for the
  covered half of a merged range, and custom date codes such as `yyyy\-mm\-dd`; the reader
  handles all of them.

Decisions made while building it:

- The workbook is found through `_rels/.rels` (falling back to `xl/workbook.xml`); shared
  strings and styles through the workbook's relationships (falling back to fixed paths).
  Part names match without regard to case; targets are percent-decoded and `..`-normalised.
- The 5,000,000-cell limit is measured on the bounding rectangle, so one cell at `XFD1048576`
  is refused before anything is allocated.
- A sheet named `first` or `all` cannot be picked by name. Names match exactly, then without
  regard to case. No worksheet at all, or a chart sheet asked for by name: `shape-mismatch`.
- A non-decimal number and an unexpected `t="b"` value stay text; an empty `<v>` on a formula
  counts as "not calculated"; a malformed reference (`1A`) is `input-corrupt`.
- The date rule also removes `_x` and `*x` padding, so currency formats are not taken for dates.
- The writer escapes `\r` as `_x000D_`, U+FFFE and U+FFFF, and a literal `_xHHHH_` with
  `_x005F_` so it survives; an empty sheet list writes one empty `Sheet1`; truncation never
  splits a surrogate pair.
