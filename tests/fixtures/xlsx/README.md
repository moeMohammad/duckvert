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

These must be saved by the real applications, which are not available on the machine where
the library was written. Their tests are skipped while the files are missing:

| Fixture | Save it from | Contents |
|---|---|---|
| `excel-basic.xlsx` | Excel (Windows or Mac), "Excel Workbook" | Text, numbers, booleans, a date and a date-time, a formula with its result, a merged range, an error cell (`=1/0`) |
| `excel-1904.xlsx` | Excel for Mac with "Use 1904 date system" on | Dates and a date-time |
| `excel-strict.xlsx` | Excel, "Strict Open XML Spreadsheet" | Same as `excel-basic.xlsx` |
| `gsheets-basic.xlsx` | Google Sheets, File → Download → Microsoft Excel | Same as `excel-basic.xlsx` |

Keep each file under 20 KB, and write its `.expected.json` by hand.

A real workbook saved by Excel for iOS is used by U-XLS-34 from `tests/fixtures/local/excel-ios.xlsx`
(git-ignored: it holds personal data). It does not replace `excel-basic.xlsx`, which needs the
specific contents listed above.
