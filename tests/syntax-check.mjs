#!/usr/bin/env node
/**
 * Static integrity checks:
 *   1. Every .js / .mjs file parses as an ES module (`node --check`).
 *   2. Every relative import resolves to a real file.
 *   3. Every local <script src>, <link href> and <img src> in HTML exists.
 *   4. Every CSS url(...) reference exists.
 *   5. No leftover TODO / FIXME / lorem ipsum placeholders.
 *
 * Run with `npm run check` (also part of `npm test`).
 */
import { readdir, readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.tmp', 'dist']);

const failures = [];
const notes = [];

function rel(file) {
  return relative(ROOT, file).split(sep).join('/');
}

async function walk(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      await walk(join(dir, entry.name), out);
    } else if (entry.isFile()) {
      out.push(join(dir, entry.name));
    }
  }
  return out;
}

const files = await walk(ROOT);
const jsFiles = files.filter((file) => ['.js', '.mjs'].includes(extname(file)));
const htmlFiles = files.filter((file) => extname(file) === '.html');
const cssFiles = files.filter((file) => extname(file) === '.css');

/* ── 1. Syntax ───────────────────────────────────────────────── */
for (const file of jsFiles) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status !== 0) {
    failures.push(`Syntax error in ${rel(file)}\n${(result.stderr || '').trim()}`);
  }
}

/* ── 2. Relative imports ─────────────────────────────────────── */
const IMPORT_RE = /(?:from\s*|import\s*\(\s*|import\s*)['"]([^'"]+)['"]/g;

for (const file of jsFiles) {
  const source = await readFile(file, 'utf8');
  for (const match of source.matchAll(IMPORT_RE)) {
    const specifier = match[1];
    if (!specifier.startsWith('.')) continue; // bare package or URL
    const target = resolve(dirname(file), specifier);
    const candidates = [target, `${target}.js`, `${target}.mjs`, join(target, 'index.js')];
    if (!candidates.some((candidate) => existsSync(candidate))) {
      failures.push(`Unresolved import "${specifier}" in ${rel(file)}`);
    }
  }
}

/* ── 3. HTML asset references ───────────────────────────────── */
const ATTR_RE = /\b(?:src|href)\s*=\s*["']([^"']+)["']/gi;
const SKIP_SCHEMES = /^(?:[a-z]+:|\/\/|#)/i;

for (const file of htmlFiles) {
  const source = await readFile(file, 'utf8');
  for (const match of source.matchAll(ATTR_RE)) {
    const raw = match[1].trim();
    if (!raw || SKIP_SCHEMES.test(raw)) continue;
    const clean = raw.split('#')[0].split('?')[0];
    if (!clean) continue;
    const target = resolve(dirname(file), decodeURIComponent(clean));
    if (!existsSync(target)) {
      failures.push(`Missing HTML asset "${raw}" referenced by ${rel(file)}`);
    }
  }

  if (rel(file) !== '404.html' && !/<script[^>]*type=["']module["']/i.test(source)) {
    failures.push(`${rel(file)} has no ES module entry script`);
  }
}

/* ── 4. CSS url() references ────────────────────────────────── */
const CSS_URL_RE = /url\(\s*["']?([^"')]+)["']?\s*\)/gi;

for (const file of cssFiles) {
  const source = await readFile(file, 'utf8');
  for (const match of source.matchAll(CSS_URL_RE)) {
    const raw = match[1].trim();
    if (!raw || SKIP_SCHEMES.test(raw)) continue;
    const clean = raw.split('#')[0].split('?')[0];
    if (!clean) continue;
    const target = resolve(dirname(file), decodeURIComponent(clean));
    if (!existsSync(target)) {
      failures.push(`Missing CSS asset "${raw}" referenced by ${rel(file)}`);
    }
  }
}

/* ── 5. Placeholder scan ────────────────────────────────────── */
const PLACEHOLDER_RE = /\b(TODO|FIXME|XXX|lorem ipsum)\b/i;
const TEXT_EXTENSIONS = new Set(['.html', '.css', '.js', '.mjs', '.sql', '.md', '.ts']);

for (const file of files) {
  if (!TEXT_EXTENSIONS.has(extname(file))) continue;
  if (rel(file).startsWith('js/vendor/')) continue;
  if (rel(file).startsWith('tests/')) continue;
  const source = await readFile(file, 'utf8');
  const lines = source.split(/\r?\n/);
  lines.forEach((line, index) => {
    if (PLACEHOLDER_RE.test(line)) {
      failures.push(`Placeholder "${line.trim().slice(0, 60)}" at ${rel(file)}:${index + 1}`);
    }
  });
}

/* ── Report ─────────────────────────────────────────────────── */
notes.push(`Checked ${jsFiles.length} JS modules, ${htmlFiles.length} HTML pages, ${cssFiles.length} stylesheets.`);

if (failures.length) {
  console.error('\nStatic checks failed:\n');
  for (const failure of failures) console.error(`  ✖ ${failure}`);
  console.error(`\n${failures.length} problem(s) found.`);
  process.exit(1);
}

for (const note of notes) console.log(`  ✔ ${note}`);
console.log('  ✔ No unresolved imports, missing assets or placeholders.\n');
