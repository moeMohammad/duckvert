// Decides which ci jobs a change needs (.github/workflows/ci.yml, job `scope`). Prints
// `tests=` and `libreoffice=` lines for $GITHUB_OUTPUT.
//
// A pull request is compared with its base. A push to main is compared with the last commit whose
// ci run passed, not with the previous push: a newer push cancels the older run, so the previous
// push may never have been tested. Anything unexpected means "run everything".
import { pathToFileURL } from 'node:url';

/** GitHub's compare API lists at most this many files; a full list may be cut short. */
const MAX_FILES = 300;

/** Prose only: files in docs/ and Markdown files in the repository root. */
const isDoc = (path) => path.startsWith('docs/') || /^[^/]+\.md$/.test(path);

/** What the real LibreOffice download, unpack and self-test depends on. */
const LIBREOFFICE = [
  /^engines\.lock\.json$/,
  // Every release bumps the version here, so the download is always tried before one.
  /^package(-lock)?\.json$/,
  /^src\/main\/engines\//,
  /^src\/converters\/(lib|office)\//,
  /^tests\/slow\/libreoffice\./,
  /^tests\/helpers\//,
  /^scripts\/ci-scope\.mjs$/,
  /^\.github\/workflows\/ci\.yml$/,
  /^\.github\/actions\//,
];

export const EVERYTHING = { tests: true, libreoffice: true };

/** @param {string[] | null} files changed files, or null when they are not known */
export function scopeFor(files) {
  if (!files || files.length === 0 || files.length >= MAX_FILES) return EVERYTHING;
  return {
    tests: files.some((f) => !isDoc(f)),
    libreoffice: files.some((f) => LIBREOFFICE.some((p) => p.test(f))),
  };
}

async function api(path) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY, GH_TOKEN } = process.env;
  const res = await fetch(`${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/${path}`, {
    headers: { authorization: `Bearer ${GH_TOKEN}`, accept: 'application/vnd.github+json' },
  });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.json();
}

async function changedFiles() {
  const { GITHUB_EVENT_NAME, GITHUB_SHA, PR_BASE, PR_HEAD } = process.env;
  let base = PR_BASE;
  let head = PR_HEAD;
  if (GITHUB_EVENT_NAME === 'push') {
    const runs = await api('actions/workflows/ci.yml/runs?branch=main&status=success&per_page=1');
    base = runs.workflow_runs[0]?.head_sha;
    head = GITHUB_SHA;
  }
  if (!base || !head) return null;
  const { files } = await api(`compare/${base}...${head}`);
  // A renamed file counts under both names.
  return files.flatMap((f) => [f.filename, ...(f.previous_filename ? [f.previous_filename] : [])]);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  let files = null;
  try {
    files = await changedFiles();
  } catch (err) {
    console.error(`Could not list the changed files, so everything runs: ${err}`);
  }
  const scope = scopeFor(files);
  console.error(`${files?.length ?? 'unknown'} changed files`, scope);
  console.log(`tests=${scope.tests}\nlibreoffice=${scope.libreoffice}`);
}
