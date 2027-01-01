# Conversions

The authoritative list of what the app converts, which engine does it, and which options
each conversion exposes. If code and this file disagree, fix one of them in the same change.

Terms used here:

- **Format ID** — the lowercase key used in code (`jpg`, `mp4`, `docx`). Aliases map to one ID.
- **Op** — `convert`, `compress`, `merge` or `split`.
- **Lane** — which queue the job runs in: `light`, `heavy` or `office` (see ARCHITECTURE.md).

## 1. Format catalogue

| ID | Extensions | Category |
|---|---|---|
| `png` | .png | image |
| `jpg` | .jpg .jpeg | image |
| `webp` | .webp | image |
| `avif` | .avif | image |
| `gif` | .gif | image |
| `tiff` | .tif .tiff | image |
| `bmp` | .bmp | image |
| `heic` | .heic .heif | image (read only) |
| `svg` | .svg | image (read only) |
| `ico` | .ico | image |
| `mp4` | .mp4 .m4v | video |
| `mkv` | .mkv | video |
| `webm` | .webm | video |
| `mov` | .mov | video |
| `avi` | .avi | video |
| `flv` `wmv` `mpeg` `3gp` `ts` | .flv .wmv .mpg .mpeg .3gp .ts | video (read only) |
| `mp3` | .mp3 | audio |
| `wav` | .wav | audio |
| `flac` | .flac | audio |
| `m4a` | .m4a | audio |
| `aac` | .aac | audio |
| `ogg` | .ogg .oga | audio |
| `opus` | .opus | audio |
| `aiff` | .aif .aiff | audio |
| `wma` | .wma | audio (read only) |
| `doc` `docx` `odt` `rtf` `txt` | same | document (text) |
| `xls` `xlsx` `ods` | same | document (spreadsheet) |
| `ppt` `pptx` `odp` | same | document (presentation) |
| `pdf` | .pdf | pdf |
| `md` | .md .markdown | markup |
| `html` | .html .htm | markup |
| `csv` `tsv` `json` `yaml` `xml` | .csv .tsv .json .yaml .yml .xml | data |

`xlsx` belongs to both the spreadsheet family (LibreOffice, for PDF and other office
formats) and the data family (the app's own XLSX reader and writer, no LibreOffice). Each (op, from, to) triple has exactly one converter; the tables below say which.

## 2. Images — converter `image`, lane `light`

Any readable image format converts to any writable one.

| Reads | Writes |
|---|---|
| png, jpg, webp, avif, gif, tiff, bmp, heic, svg, ico | png, jpg, webp, avif, gif, tiff, bmp, ico |

Engine per format:

| Format | Read | Write |
|---|---|---|
| png, jpg, webp, avif, gif, tiff | sharp | sharp |
| svg | sharp (librsvg) | — |
| heic | ffmpeg to PNG (its default stream selection joins the tiles of a phone photo and applies the rotation), then sharp | — |
| bmp | ffmpeg to PNG, then sharp | sharp to PNG, then ffmpeg |
| ico | ffmpeg to PNG, then sharp | sharp renders PNGs at each size; own ICO writer packs them |

Options:

| Option | Applies to | Default |
|---|---|---|
| Quality (1–100) | jpg, webp, avif | 82 (avif 55) |
| Lossless | webp, avif | off |
| Resize: none, max width × height (never enlarges), percent (1–100) | all | none |
| Background colour when transparency is lost | jpg, bmp | white |
| PNG palette (reduce to 256 colours) | png | off |
| Raster density for vector input (DPI) | svg input | 144 |
| ICO sizes | ico | 16, 24, 32, 48, 64, 128, 256 |
| Enlarge for sizes bigger than the image | ico | off (larger sizes are left out with a warning) |
| Remove metadata | all | off |
| Max file size | jpg, webp, avif, png, gif | none |

Behaviour:

- EXIF orientation is always applied to pixels.
- Colour profiles are converted to sRGB unless the target keeps the embedded profile (jpg, png, tiff, webp, avif keep it).
- Animated GIF ↔ animated WebP keeps all frames. Any other target takes the first frame and adds a warning.
- Multi-page TIFF takes the first page and adds a warning. (TIFF → PDF keeps every page, see section 6.)
- Transparency becomes the background colour for jpg and bmp only; the others keep it.
- CMYK sources are converted to sRGB (their profile is not kept).
- Images larger than 16,383 × 16,383 pixels are refused with "too large" before decoding.
- An ICO input uses its largest image.
- Max file size for GIF output lowers the palette (256, 128, 64 colours) and then the size.

`image → pdf` (single file) is handled by converter `pdf-from-images`, see section 6.

## 3. Video — converter `video`, lane `heavy`

| Reads | Writes |
|---|---|
| mp4, mkv, webm, mov, avi, flv, wmv, mpeg, 3gp, ts | mp4, mkv, webm, mov, avi |

Engine: ffmpeg. Defaults per container:

| Target | Video codec | Audio codec | Alternatives offered |
|---|---|---|---|
| mp4 | H.264 (`libx264`), yuv420p, faststart | AAC 160k | H.265, AV1 |
| mkv | H.264 | AAC 160k | H.265, VP9, AV1 |
| webm | VP9 (`libvpx-vp9`) | Opus 128k | AV1 (`libsvtav1`) |
| mov | H.264 | AAC 160k | H.265 |
| avi | MPEG-4 Part 2 | MP3 192k | H.264 |

Options:

| Option | Values | Default |
|---|---|---|
| Video codec | per table above | per table above |
| Quality | High, Balanced, Small, or a custom CRF (clamped to the codec's range) | Balanced |
| Resolution | Keep, 2160p, 1440p, 1080p, 720p, 480p, 360p (never upscales) | Keep |
| Frame rate | Keep, 60, 30, 24, 15 | Keep |
| Encoder speed | Faster, Balanced, Slower | Balanced |
| Audio bitrate | 64–320 kbps (hidden when audio is removed) | per table above |
| Remove audio | on/off | off |
| Copy streams when possible | on/off | on |
| Max file size | size | none |

CRF by quality preset:

| Codec | High | Balanced | Small |
|---|---|---|---|
| H.264 | 19 | 23 | 28 |
| H.265 | 22 | 26 | 31 |
| VP9 | 26 | 32 | 38 |
| AV1 | 26 | 32 | 40 |

Behaviour:

- **Stream copy.** With "Copy streams when possible" on, and no option that forces a
  re-encode (resolution, frame rate, custom quality, max size), streams whose codecs the
  target container accepts are copied without re-encoding. MKV → MP4 with H.264 and AAC
  finishes in seconds and loses nothing.
- Container metadata and chapters are kept.
- Text subtitles are kept where the container supports them (converted to `mov_text` for
  mp4/mov, copied for mkv, WebVTT for webm). Bitmap subtitles are dropped with a warning.
- Only the first video stream is kept. All audio streams are kept for mkv, the first for other targets.
- HDR sources are not tone-mapped; a warning is added.
- Choosing a codec other than the container's default (and other than the source's) always
  re-encodes. Audio is copied only at the default audio bitrate.
- MP4 subtitles (`mov_text`) become SRT in MKV.

### Video → audio — converter `video`, lane `heavy`

Any readable video → any writable audio format. Uses the audio options in section 5. The
audio stream is copied when its codec already matches the target.

### Video ↔ GIF — converter `gif`, lane `heavy`

| Route | Options (default) |
|---|---|
| video → gif | Frame rate (12), width (480), loop (forever), max file size |
| gif → mp4, webm, mov, mkv | Quality (Balanced) |

Video → GIF uses a two-step palette (`palettegen`, `paletteuse`) for colour quality.

## 4. Compress — op `compress`

Output format equals input format.

| Format | Converter | Light | Balanced | Strong |
|---|---|---|---|---|
| jpg | `image` | quality 85 | 75 | 60 |
| webp | `image` | quality 85 | 75 | 60 |
| avif | `image` | quality 60 | 50 | 40 |
| png | `image` | lossless, maximum effort | palette, 256 colours | palette, 64 colours |
| gif | `gif` | new 128-colour palette | 15 fps cap, 80% size, 128 colours | 10 fps cap, 60% size, 64 colours |
| mp4, mkv, webm, mov | `video` | CRF as "High" | CRF as "Balanced" | CRF as "Small", capped at 720p |
| mp3, m4a, aac, ogg, opus | `audio` | 192 kbps | 128 kbps | 96 kbps |
| flac | `audio` | compression level 8 (lossless) | same | same |
| pdf | `pdf-compress` | images to 150 DPI, quality 80 | 120 DPI, quality 65 | 96 DPI, quality 50 |

Instead of a level, the user can set a max file size or a percentage of the original. In
the descriptors this is one set of fields shared by every Compress route: `mode` (level,
size, percent), `level`, `maxBytes`, `percent` (5–95, step 5, default 50).
Compress removes metadata from images (orientation is applied first).
WAV, AIFF, BMP and TIFF are not offered in Compress; the app suggests converting them instead.

PDF compression recompresses embedded JPEG and simple 8-bit RGB/grey images and repacks
the file's structure. Text, vectors and fonts are untouched. PDFs made mostly of text
shrink very little.

## 5. Audio — converter `audio`, lane `light`

| Reads | Writes |
|---|---|
| mp3, wav, flac, m4a, aac, ogg, opus, aiff, wma | mp3, wav, flac, m4a, aac, ogg, opus, aiff |

Engine: ffmpeg.

| Target | Encoder | Default |
|---|---|---|
| mp3 | `libmp3lame` | 192 kbps |
| m4a, aac | `aac` | 160 kbps |
| ogg | `libvorbis` | 160 kbps |
| opus | `libopus` | 128 kbps |
| flac | `flac` | level 5 |
| wav, aiff | PCM | 16-bit |

Options: bitrate (lossy targets; 32–320 kbps, Opus from 16), sample rate (keep, 48000, 44100,
22050), channels (keep, stereo, mono), bit depth (wav, aiff, flac: 16 or 24), max file size
(lossy targets). Tags are kept where the target supports them; cover art is kept for mp3, m4a
and flac.

- Ogg Vorbis output is at least 44.1 kHz (libvorbis cannot encode common bitrates at lower
  rates), with the bitrate clamped to mono 32–192 kbps and stereo 48–320 kbps.
- 5.1 sources become stereo for mp3, aac and m4a. Opus (also in WebM) keeps the channels; a
  layout it does not have, such as 5.1(side), becomes the nearest one it has.
- Compress for FLAC has no options: it always uses compression level 8 and keeps the bit depth
  of the source.

## 6. PDF

| Route | Op | Converter | Engine | Lane | Arity |
|---|---|---|---|---|---|
| images → pdf | `convert` (1 file), `merge` (several) | `pdf-from-images` | sharp + pdf-lib | light | one-to-one, many-to-one |
| pdf + pdf … → pdf | `merge` | `pdf-merge` | pdf-lib | light | many-to-one |
| pdf → pdf parts | `split` | `pdf-split` | pdf-lib | light | one-to-many |
| pdf → pdf smaller | `compress` | `pdf-compress` | pdf-lib + sharp | light | one-to-one |
| pdf → png, jpg, webp | `convert` | `pdf-to-images` | pdfium + sharp | light | one-to-many |
| pdf → txt | `convert` | `pdf-to-text` | pdfium | light | one-to-one |
| pdf → docx | `convert` | `office` | LibreOffice | office | one-to-one |

Options:

| Tool | Options (default) |
|---|---|
| Images to PDF | Page size: fit image, A4, Letter (fit image). Orientation: auto. Margin in mm (0). Image quality for non-JPEG sources (90) |
| Merge | Input order. "Show and arrange pages" (off): the pages to take from each file, in any order |
| Split | Mode: ranges such as `1-3, 7, 10-`; every N pages; one file per page |
| PDF to images | Format (png), DPI (150; range 72–600), page range (all), quality for jpg/webp (85) |

Behaviour:

- **Images to PDF.** One page per image, in the order given; a multi-page TIFF gives one page for
  each of its pages, sized on its own. "Fit the image" makes the page the
  image's size at its stored DPI (72 DPI when it has none, so 1 pixel = 1 point), plus the
  margin. A4 and Letter scale the image to fit inside the margins (up or down), centred;
  "Automatic" orientation turns the page landscape for a wide image. JPEGs are embedded
  unchanged unless their EXIF orientation needs applying or they are CMYK. Images with
  transparency keep it (PNG with a soft mask); other images are embedded as JPEG at the
  quality option.
- **Merge** names the result after the first file with `-merged`. It takes whole files in list
  order, unless "Show and arrange pages" is on. That shows a picture of every page of every file;
  pages can be put in any order, across files, or removed, by mouse or keyboard. A file that is
  damaged or needs a password is one card with "No preview". Moving a file moves all its pages
  together. "Reset pages" puts every page back, file by file. With the option switched off again the
  files are merged whole; the arrangement comes back with the option, unless the files were
  reordered in between. Pages of at least two files are needed.
- A merged file holds nothing of the pages that were left out: links to them stop working, as in
  Split. A page that no longer exists when the job runs makes it fail, naming the file.
- When one file makes **Merge** or **Images to PDF** fail, the message names that file.
- **Split** writes one file per group into a folder named after the source
  (`<name>-001.pdf`, …). Ranges may overlap and may be open (`10-`); a range past the last page
  fails before anything is written. A part holds only its own pages: links to other pages stop
  working instead of bringing those pages along.
- **PDF to images** renders on a white background at the DPI (page size × DPI / 72, rounded),
  one page at a time, into a folder named after the source.
- **PDF to text** separates pages with a blank line.

Limits:

- PDFs that need a password to open fail with a clear message.
- PDFs that are encrypted only to carry restrictions (no copying, no changes) open without a
  password in any viewer, and are accepted here too. The PDFs written from them are not
  encrypted, so they do not carry the restrictions.
- PDF → DOCX is a best-effort reconstruction. Complex layouts will not match the original.
  The UI says so next to the target.
- PDF → TXT returns the text layer. Scanned PDFs produce an empty file and a warning (no OCR).

## 7. Office documents — converter `office`, lane `office`

Engine: LibreOffice in headless mode. Requires LibreOffice (found or downloaded on demand).

| Family | Reads | Writes |
|---|---|---|
| Text | doc, docx, odt, rtf, txt | pdf, docx, odt, rtf, txt |
| Spreadsheet | xls, xlsx, ods | pdf, xlsx, ods, csv (from xls and ods only) |
| Presentation | ppt, pptx, odp | pdf, pptx, odp |

Conversions cross families only towards `pdf`. `xlsx → csv` belongs to the data converter
(section 9) and needs no LibreOffice; `xls → csv` and `ods → csv` belong to `office`.

Options for `→ pdf`: page range (all; e.g. `1-3, 7`), image quality (90), PDF/A-2b (off).

- Text output is UTF-8. CSV output uses commas and quotes only where a value needs it; only
  the first sheet is exported.
- A document LibreOffice cannot open fails with "the file seems to be damaged".

Limits:

- Layout depends on the fonts installed on the machine. A missing font is substituted, which can move line and page breaks.
- No progress percentage is available; rows show an indeterminate indicator.
- Each file has a time limit (default 5 minutes).

## 8. Markup — converter `markup`, lane `light`

| Route | Engine | Needs LibreOffice |
|---|---|---|
| md → html | markdown-it | no |
| md → pdf | markdown-it, then Chromium print-to-PDF | no |
| html → pdf | Chromium print-to-PDF | no |
| md → docx | markdown-it, then LibreOffice | yes |
| html → docx | LibreOffice | yes |

Options for `→ pdf`: page size (A4, Letter, Legal, A3, A5; default A4), margins (none 0 mm,
narrow 10 mm, normal 20 mm, wide 30 mm; default normal), landscape (off), print backgrounds (on).
Options for `md →`: GitHub-flavoured extensions — tables, task lists, strikethrough and bare
links (on); built-in stylesheet (on).

Scripts in the source never run. Images referenced by relative path next to the source file
load; remote images and stylesheets are blocked.

Details:

- Raw HTML inside Markdown is escaped and shown as text (markdown-it `html: false`), so a
  `<script>` in a Markdown file appears literally in the output and never runs. Task lists are
  Duckvert's own: `- [ ]` and `- [x]` become disabled checkboxes.
- md → html writes a complete page with a content security policy that allows images and
  inline styles only, so the page cannot run scripts even when opened in a browser. Relative
  image paths are kept as written; they resolve when the page sits next to its images.
- → pdf prints in a hidden window with scripts off. It may read files in the source's folder
  and nothing else: no network, no other folders, no network shares. A page that has not
  finished loading after 120 s fails with `timeout`.
- → docx puts pictures from the source's folder (or below it) into the document, 100 MB in all;
  other pictures are left out with a warning.
- → docx goes through LibreOffice (HTML (StarWriter) import). Before LibreOffice sees the
  page, every URL that names another machine is removed from tags and style sheets (links
  stay, so the document keeps its hyperlinks), and LibreOffice's own network access is
  blocked by its profile.
- Input is UTF-8 (a byte-order mark is honoured; other encodings are read as Latin-1 with a
  warning). Empty files fail with `input-corrupt`; files over 50 MB with `too-large`.

## 9. Data — converter `data`, lane `light`

Every pair among csv, tsv, json, yaml, xml and xlsx, and csv → pdf.

Engines: the app's own CSV/TSV parser, the app's own XLSX reader and writer, built-in JSON,
`yaml`, `fast-xml-parser`, and Chromium print-to-PDF for csv → pdf. None of these routes needs
LibreOffice.

Two shapes exist: **tabular** (csv, tsv, xlsx) and **tree** (json, yaml, xml).

| Direction | Rule |
|---|---|
| tabular → tabular | Cells copied. xlsx with several sheets: the chosen sheet, or one output per sheet |
| tree → tree | Structure copied |
| tabular → tree | An array of objects, one per row, keyed by header |
| tree → tabular | The value must be an array of objects, or an object with exactly one array-of-objects property. Nested objects flatten to `a.b` columns. Nested arrays are written as JSON text in the cell. Anything else fails with "this data is not a table" |

Options:

| Option | Applies to | Default |
|---|---|---|
| First row is a header | csv, tsv, xlsx input | on |
| Delimiter | csv | auto-detect in, `,` out |
| Page size: A4, Letter, Legal, A3, A5 | pdf output | A4 |
| Orientation: automatic, portrait, landscape | pdf output | automatic |
| Margins: none 0 mm, narrow 10 mm, normal 20 mm, wide 30 mm | pdf output | narrow |
| Detect numbers and booleans | csv, tsv input (not for pdf) | on (values with leading zeros or more than 15 digits stay text). XLSX cells already carry their type |
| Sheet | xlsx input | first; or "all sheets" |
| Indent | json, yaml, xml output | 2 spaces |
| Root and row element names | xml output | `rows`, `row` |
| Add byte-order mark (for Excel) | csv, tsv output | off |

XLSX support covers cell values only:

| | Behaviour |
|---|---|
| Reading | Numbers, text and booleans keep their types. Dates and times become ISO 8601 text (`2026-11-27`, `2026-11-27T14:30:00`). A formula gives its last calculated result. A merged cell gives its value once, in the top-left position. Error cells (`#DIV/0!`) become empty and add a warning |
| Writing | One sheet (or one per input when the source has several), with numbers, text and booleans typed. Dates are written as ISO text. No formatting, column widths or formulas |
| Not supported | Password-protected workbooks, the legacy `.xls` binary format (use the office route), sheets over 40 MB of XML (about 600,000 cells), charts, images and styling |

The XLSX code is Duckvert's own; its specification is [XLSX-LIBRARY.md](XLSX-LIBRARY.md).

CSV details: an empty unquoted cell is empty (`null`), a quoted `""` is empty text; quoted
values are type-detected too (`"3"` is a number); numbers follow
`-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?` with at most 15 significant digits (`.5`, `-007`, `1e400`
stay text); ragged rows are padded to the widest row; CSV and TSV output use CRLF line
endings. Formula-like values (`=`, `+`, `-`, `@` at the start) are written as they are.

**CSV → PDF** prints the rows as a table:

- Values appear exactly as written (`1.50`, `007`); numbers are aligned right. Empty and repeated
  column names stay as they are. The header row is repeated on every page; with "First row is a
  header" off, it is an ordinary row.
- The type is 10 pt, or as small as 7 pt when that keeps short values on one line. "Automatic"
  orientation turns the page for a table that is too wide for portrait.
- Columns that still do not fit continue on further pages, as in a spreadsheet program: all rows
  for the first group of columns, then all rows for the next, each with the first column repeated.
- At most 500,000 cells (about 20 seconds and 2,000 pages); more fails with "too large". A file
  with no rows fails as `input-corrupt`. Long tables are printed in parts of 20,000 cells, so a
  page can end early where a part ends.

XML attributes map to keys prefixed `@_`, and element text to `#text`. Element and attribute
values that are exactly a number (the CSV rule above) or `true`/`false` are typed; anything
else stays text. CDATA is read as text and namespace prefixes are kept in key names
(`dc:title`). A document that declares entities (`<!ENTITY`) is refused as `input-corrupt`,
which stops entity-expansion bombs. A file that is `<rows><row>…</row></rows>`, the shape
Duckvert writes, reads back as the array of rows. Element names that are not valid XML are
replaced (`bad name` → `bad_name`) with a warning; if two fields would get the same name, the
later one gets a number (`bad_name_2`). XML → tabular uses the first repeated
element as the rows.

JSON: numbers too large to hold exactly (integers past 2^53) are kept as text with a warning;
a repeated key keeps its last value; an invalid file reports the line and column of the first
error. YAML is read as YAML 1.2 (core schema), so `no`, `on`, `yes` and dates stay text; a
file with several documents becomes an array of them; anchors and merge keys are resolved.
YAML output quotes strings that would otherwise read back as numbers or booleans.

xlsx with "All sheets" gives one CSV or TSV per sheet, named after the sheet, in a folder
named after the workbook; to json, yaml or xml it gives an object keyed by sheet name; to
xlsx it copies every sheet.

Input is read as UTF-8 (a byte-order mark is honoured); a file that is not valid UTF-8 is
read as Latin-1 (Windows-1252) with a warning. Output is UTF-8. Files over 200 MB are
refused in v1 before they are read.

## 10. Adding a conversion

1. Add the format to the catalogue if it is new.
2. Add the route to an existing converter's descriptor, or create a converter (see IMPLEMENTATION.md, "Converter contract").
3. Add a fixture and an integration test.
4. Update this file.
