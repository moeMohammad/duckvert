# Security

Duckvert opens files from anywhere, so a file that crashes an engine, escapes the staging
folder or makes the app reach the network is a security bug. The security model is described
in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and the settings it relies on in
[docs/IMPLEMENTATION.md](docs/IMPLEMENTATION.md) section 19.

## Reporting a vulnerability

Please report it privately through GitHub: open the repository's **Security** tab and choose
**Report a vulnerability**. Do not open a public issue. Include the Duckvert version, your OS,
and a sample file or steps that show the problem.

Bugs in a bundled engine (ffmpeg, libvips/sharp, PDFium, LibreOffice) should also go to that
project; tell us too, so the pinned version can be updated.

## Supported versions

Only the latest release gets fixes.
