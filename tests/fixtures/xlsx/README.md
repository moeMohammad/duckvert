# XLSX fixtures

Used by `src/converters/data/xlsx.test.ts` (see `docs/XLSX-LIBRARY.md` section 10). Each
workbook has a `<name>.expected.json` beside it: the result of
`readXlsx(file, { sheet: 'all' })` without the warnings, i.e. `{ sheets: [{ name, rows }] }`.
Expected values are written by hand from what the workbook contains, not copied from the
reader's output.

| Fixture | How it was made |
|---|---|
| `inline-strings.xlsx` | `node tests/fixtures/xlsx/make-inline-strings.ts` (hand-written XML packed with `src/converters/lib/zip.ts`). The script also writes the expected JSON. |
| `libreoffice-basic.xlsx` | LibreOffice 26.8.3 from `libreoffice-basic.fods` (hand-written flat ODF): `soffice --headless -env:UserInstallation=file:///tmp/<dir>/profile --convert-to "xlsx:Calc MS Excel 2007 XML" --outdir <dir> libreoffice-basic.fods` |
| `excel-basic.xlsx` | Microsoft Excel for Mac 16.118, "Excel Workbook" (`.xlsx`): text, numbers, booleans, date, date-time, formula with cached result, merged range `A4:B4`, error cell `=1/0`, and a second sheet |
| `excel-1904.xlsx` | Microsoft Excel for Mac 16.118 with "Use 1904 date system" enabled (`date1904="1"`): epoch and modern dates and date-times |
| `excel-strict.xlsx` | Microsoft Excel for Mac 16.118, "Strict Open XML Spreadsheet" (`conformance="strict"`, `http://purl.oclc.org/ooxml/spreadsheetml/main`): same contents as `excel-basic.xlsx` (Excel stores dates as `t="d"` ISO 8601 strings in strict mode) |
| `gsheets-basic.xlsx` | Google Sheets exported via `gsheets readonly export --format xlsx`: same contents as `excel-basic.xlsx` (Google Sheets exports `=1/0` as `t="str"` with value `#DIV/0!`) |

Keep each file under 20 KB, and write its `.expected.json` by hand.

A real workbook saved by Excel for iOS is used by U-XLS-34 from `tests/fixtures/local/excel-ios.xlsx`
(git-ignored: it holds personal data).
