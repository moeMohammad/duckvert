# Duckvert

A desktop app that converts and compresses files on your own machine. Nothing is uploaded.

**Status:** in development. See [docs/ROADMAP.md](docs/ROADMAP.md) and [unfinished.md](unfinished.md).

## What it will do

- **Convert** images, video, audio, Office documents, PDFs, Markdown/HTML and data files
  (CSV, JSON, YAML, XML, XLSX)
- **Compress** images, video, audio and PDFs, by level or to a maximum file size
- **PDF tools**: merge, split, images → PDF, PDF → images
- **Right-click → Convert with Duckvert** in the file manager
- Runs on Linux, Windows and macOS (Apple Silicon)

Office conversions use LibreOffice. If it is not installed, the app offers to download a
private copy the first time it is needed.

## Documentation

| Document | Contents |
|---|---|
| [SPEC.md](SPEC.md) | What the product does and what is out of scope |
| [docs/CONVERSIONS.md](docs/CONVERSIONS.md) | Every supported conversion, its engine and options |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Processes, data flow, security model, design decisions |
| [docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) | Contracts, repository layout, algorithms, packaging |
| [docs/XLSX-LIBRARY.md](docs/XLSX-LIBRARY.md) | Specification of the in-house ZIP and XLSX library |
| [docs/TESTING.md](docs/TESTING.md) | The test plan: every required test, by ID |
| [docs/ROADMAP.md](docs/ROADMAP.md) | Milestones and acceptance checks |
| [AGENTS.md](AGENTS.md) | Rules for coding agents (and a good summary for humans) |

## Development

Requires Node.js 24 and npm. The commands below work once milestone M0 is complete.

```
npm install     # installs dependencies and fetches ffmpeg for your platform
npm run dev     # start the app
npm test        # unit tests
npm run dist    # build an installer for your platform
```

## Installing unsigned builds

The installers are not code-signed.

- **Windows:** SmartScreen shows "Windows protected your PC". Choose More info → Run anyway.
- **macOS:** the first launch is blocked. Open System Settings → Privacy & Security and
  choose Open Anyway.
- **Linux:** make the AppImage executable (`chmod +x`), or install the rpm or deb.

## Third-party engines

ffmpeg (GPL build), libvips via sharp, PDFium, pdf-lib, and LibreOffice (downloaded
separately, MPL). The bundled ffmpeg build is GPL-licensed; see SPEC.md, "Open items", before
distributing installers publicly.
