// Dossier builder for this entry (makefun/dossier/v1 format).
//
// The grader requires /output/dossier.json to be byte-for-byte the dossier of
// the output directory: the screenshots from screenshots/ (first by name is
// the cover) plus a text of the dashboard source capped at a byte budget.
// This module builds exactly that document from a directory holding
// dashboard/ and screenshots/, using only the Node standard library and
// erasable TypeScript so `node main.ts` runs it as-is.
//
// Text layout: a "## Dashboard" block (file count, total bytes, each file's
// path and size), then "## Source" with one section per text file (path,
// size, line count, contents in a fenced block), files in path order. The
// text fits a UTF-8 byte cap: whole files while they fit, then the first
// file that does not fit is cut after its last complete line that fits
// (with a note of how many lines are hidden), then a final cut line naming
// how many whole files and bytes were left out. Files whose extension is
// not a text extension are named in the Dashboard block only.
//
// The builder refuses: a missing/empty screenshots/, screenshot names that
// are not plain file names, screenshots that are not whole PNG/JPEG files,
// counts or sizes past the caps, dashboard entries that are not plain
// regular files (links, dot-directories, bad names), and a dossier past
// 4 MiB. Caps other than the text cap only refuse; they never shape bytes.

import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

export const DOSSIER_SCHEMA = 'makefun/dossier/v1';
export const DOSSIER_MAX_BYTES = 4 * 1024 * 1024;
export const DOSSIER_MAX_IMAGES = 8;
// A plain file name: letter/digit/underscore first, then letters, digits and . _ -, 1..128 chars.
export const PLAIN_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
// Extensions whose contents the dossier text shows.
export const TEXT_FILE = /\.(?:html|css|js|json|mjs|svg|md|txt)$/;

export interface DossierCaps {
  text_max_bytes: number;
  screenshots?: { max: number; max_bytes: number };
  dashboard?: { max_files: number; max_bytes: number };
}

export class DossierError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DossierError';
  }
}

// ------------------------------------------------------------ small helpers

const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const cmpCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const utf8Len = (s: string): number => Buffer.byteLength(s, 'utf8');

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG_HEAD = [0xff, 0xd8, 0xff];
const startsWithBytes = (bytes: Uint8Array, head: readonly number[]): boolean =>
  bytes.length >= head.length && head.every((b, i) => bytes[i] === b);

/** Read a regular file of at most `cap` bytes, never through a symlink. */
function readFileCapped(path: string, cap: number, what: string): Uint8Array {
  let size: number;
  try {
    const st = lstatSync(path);
    if (!st.isFile()) throw new DossierError(`buildDossier: ${what} is not a regular file`);
    size = st.size;
  } catch (err) {
    if (err instanceof DossierError) throw err;
    throw new DossierError(`buildDossier: ${what} cannot be read`);
  }
  if (size > cap) throw new DossierError(`buildDossier: ${what} is ${size} bytes, over the ${cap} a dossier reads`);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch {
    throw new DossierError(`buildDossier: ${what} is not a regular file`);
  }
  try {
    const now = fstatSync(fd).size;
    if (now > cap) throw new DossierError(`buildDossier: ${what} is ${now} bytes, over the ${cap} a dossier reads`);
    const buf = Buffer.alloc(now);
    let at = 0;
    while (at < buf.length) {
      const n = readSync(fd, buf, at, buf.length - at, at);
      if (n === 0) break;
      at += n;
    }
    return new Uint8Array(buf.buffer, buf.byteOffset, at);
  } finally {
    closeSync(fd);
  }
}

/** Line count of a byte string: 0 when empty, else newlines plus a final unterminated line. */
function countLines(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  let n = 0;
  for (const b of bytes) if (b === 0x0a) n++;
  return bytes[bytes.length - 1] === 0x0a ? n : n + 1;
}

/** Markdown fence longer than any backtick run in the body, at least three. */
function fenceAround(body: string): string {
  let longest = 0;
  for (const run of body.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return '`'.repeat(Math.max(3, longest + 1));
}

/** Fence language for a path: its extension, with mjs shown as js. */
function fenceLanguage(path: string): string {
  const ext = path.slice(path.lastIndexOf('.') + 1);
  return ext === 'mjs' ? 'js' : ext;
}

/**
 * Canonical JSON: object keys in code-unit order, no whitespace. Accepts
 * null, booleans, finite numbers, strings, arrays and plain objects only.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`canonicalJson: ${value} is not a finite number`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map((v) => canonicalJson(v)).join(',')}]`;
  if (typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) throw new TypeError('canonicalJson: only plain objects and arrays');
    const o = value as Record<string, unknown>;
    return `{${Object.keys(o)
      .sort(cmpCodeUnit)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  throw new TypeError(`canonicalJson: a ${typeof value} has no JSON form`);
}

// ------------------------------------------------------------ dashboard walk

interface DashEntry {
  path: string;
  size: number;
}

/** Every regular file under `root`, relative paths in code-unit order, with sizes. */
function listDashboard(root: string, caps: { max_files: number; max_bytes: number } | null): DashEntry[] {
  let st: import('node:fs').Stats;
  try {
    st = lstatSync(root);
  } catch {
    throw new DossierError('buildDossier: no dashboard/ directory: the page and its source are what the judge reads');
  }
  if (!st.isDirectory()) throw new DossierError('buildDossier: dashboard is not a directory');
  const found: DashEntry[] = [];
  let totalBytes = 0;
  const pending: string[] = [''];
  while (pending.length > 0) {
    const rel = pending.pop()!;
    for (const e of readdirSync(rel === '' ? root : join(root, rel), { withFileTypes: true })) {
      const p = rel === '' ? e.name : `${rel}/${e.name}`;
      if (e.isDirectory()) {
        if (e.name.startsWith('.')) throw new DossierError(`buildDossier: dashboard/${p} is a dot-directory`);
        pending.push(p);
      } else if (e.isFile()) {
        if (!PLAIN_NAME.test(e.name))
          throw new DossierError(`buildDossier: dashboard/${p}: a file's name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
        const size = lstatSync(join(root, p)).size;
        found.push({ path: p, size });
        totalBytes += size;
        if (caps !== null && found.length > caps.max_files)
          throw new DossierError(`buildDossier: dashboard/ holds more than the ${caps.max_files} files it may`);
        if (caps !== null && totalBytes > caps.max_bytes)
          throw new DossierError(`buildDossier: dashboard/'s files come to more than the ${caps.max_bytes} bytes they may`);
      } else {
        throw new DossierError(`buildDossier: dashboard/${p} is neither a file nor a directory`);
      }
    }
  }
  return found.sort((a, b) => cmpCodeUnit(a.path, b.path));
}

// ------------------------------------------------------------ the dossier

interface ShownBody {
  raw: Uint8Array;
  text: string;
  fence: string;
  lang: string;
  block: string;
  lines: number;
}

interface Section {
  heading: string;
  body: ShownBody | null;
  size: number; // heading + block, in UTF-8 bytes
  rawBytes: number; // the file's own byte length
}

/**
 * The cut form of one file's section: heading, fence with the first k lines
 * (k maximal, at least 1, fewer than all lines), a note of hidden lines,
 * then `tail(hiddenBytes)`. Null when not even one line fits in `room`.
 * Cuts land only after a line feed, so no UTF-8 sequence is split.
 */
function cutSection(heading: string, body: ShownBody, room: number, tail: (hidden: number) => string): string | null {
  const total = body.lines;
  const lines = body.text.split('\n');
  const open = `${body.fence}${body.lang}\n`;
  const close = `${body.fence}\n\n`;
  const note = (k: number): string => `[${total - k} of this file's ${total} lines not shown.]\n`;
  const fixed = utf8Len(heading) + utf8Len(open) + utf8Len(close);
  let best = 0;
  let shownBytes = 0;
  let rawAt = 0;
  for (let k = 1; k < total; k++) {
    shownBytes += utf8Len(lines[k - 1]!) + 1;
    rawAt = body.raw.indexOf(0x0a, rawAt) + 1;
    if (fixed + shownBytes + utf8Len(note(k)) + utf8Len(tail(body.raw.length - rawAt)) <= room) best = k;
  }
  if (best === 0) return null;
  let rawEnd = 0;
  for (let k = 0; k < best; k++) rawEnd = body.raw.indexOf(0x0a, rawEnd) + 1;
  const headText = lines
    .slice(0, best)
    .map((l) => `${l}\n`)
    .join('');
  return `${heading}${open}${headText}${close}${note(best)}${tail(body.raw.length - rawEnd)}`;
}

function positiveIntCap(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v <= 0)
    throw new DossierError(`buildDossier: ${label} must be a positive integer, not ${String(v)}`);
  return v;
}

/**
 * Build the dossier of `dir` (holding dashboard/ and screenshots/) as
 * canonical JSON bytes. Throws DossierError for anything it refuses.
 */
export function buildDossier(dir: string, caps: DossierCaps): Uint8Array {
  const max = caps.text_max_bytes;
  if (!Number.isSafeInteger(max) || max <= 0)
    throw new DossierError(`buildDossier: caps.text_max_bytes must be a positive integer, not ${String(max)}`);

  let maxImages = { n: DOSSIER_MAX_IMAGES, whose: 'a dossier holds' };
  let maxImageBytes = { n: DOSSIER_MAX_BYTES, whose: 'a dossier holds' };
  if (caps.screenshots !== undefined) {
    const s = caps.screenshots as { max?: unknown; max_bytes?: unknown } | null;
    if (typeof s !== 'object' || s === null) throw new DossierError('buildDossier: caps.screenshots must be an object {max, max_bytes}');
    const sMax = positiveIntCap(s.max, 'caps.screenshots.max');
    const sBytes = positiveIntCap(s.max_bytes, 'caps.screenshots.max_bytes');
    if (sMax < maxImages.n) maxImages = { n: sMax, whose: 'caps.screenshots.max allows' };
    if (sBytes < maxImageBytes.n) maxImageBytes = { n: sBytes, whose: 'caps.screenshots.max_bytes allows' };
  }
  let fileCaps: { max_files: number; max_bytes: number } | null = null;
  if (caps.dashboard !== undefined) {
    const d = caps.dashboard as { max_files?: unknown; max_bytes?: unknown } | null;
    if (typeof d !== 'object' || d === null) throw new DossierError('buildDossier: caps.dashboard must be an object {max_files, max_bytes}');
    fileCaps = {
      max_files: positiveIntCap(d.max_files, 'caps.dashboard.max_files'),
      max_bytes: positiveIntCap(d.max_bytes, 'caps.dashboard.max_bytes'),
    };
  }

  const files = listDashboard(join(dir, 'dashboard'), fileCaps);

  const shotsDir = join(dir, 'screenshots');
  let shotNames: string[];
  try {
    shotNames = readdirSync(shotsDir, { withFileTypes: true })
      .filter((e) => e.isFile() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort(cmpCodeUnit);
  } catch (err) {
    if ((err as { code?: string }).code === 'ENOENT')
      throw new DossierError('buildDossier: no screenshots/ directory: the first screenshot is the cover');
    throw new DossierError('buildDossier: screenshots/ cannot be read');
  }
  if (shotNames.length === 0) throw new DossierError('buildDossier: screenshots/ holds no image: the first is the cover');
  if (shotNames.length > maxImages.n)
    throw new DossierError(`buildDossier: screenshots/ holds ${shotNames.length} files, over the ${maxImages.n} ${maxImages.whose}`);
  const images = shotNames.map((name) => {
    if (!PLAIN_NAME.test(name))
      throw new DossierError(`buildDossier: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters, not starting with . or -`);
    const bytes = readFileCapped(join(shotsDir, name), maxImageBytes.n, `screenshots/${name}`);
    const media_type = startsWithBytes(bytes, PNG_HEAD) ? 'image/png' : startsWithBytes(bytes, JPEG_HEAD) ? 'image/jpeg' : null;
    if (media_type === null) throw new DossierError(`buildDossier: screenshots/${name} is neither a PNG nor a JPEG`);
    return { name, media_type, sha256: sha256Hex(bytes), base64: Buffer.from(bytes).toString('base64') };
  });

  const head = [
    '## Dashboard',
    '',
    `Files: ${files.length} (${files.reduce((n, f) => n + f.size, 0)} bytes)`,
    ...files.map((f) => `- ${f.path} (${f.size} bytes)`),
    '',
    '## Source',
    '',
    '',
  ].join('\n');

  const sections: Section[] = files
    .filter((f) => TEXT_FILE.test(f.path))
    .map((f) => {
      const raw = readFileCapped(join(dir, 'dashboard', f.path), DOSSIER_MAX_BYTES, `dashboard/${f.path}`);
      const lines = countLines(raw);
      const heading = `### ${f.path}\n\n${raw.length} bytes, ${lines} line${lines === 1 ? '' : 's'}\n\n`;
      if (raw.length === 0) return { heading, body: null, size: utf8Len(heading), rawBytes: 0 };
      const text = new TextDecoder('utf-8').decode(raw);
      const fence = fenceAround(text);
      const lang = fenceLanguage(f.path);
      const block = `${fence}${lang}\n${text}${text.endsWith('\n') ? '' : '\n'}${fence}\n\n`;
      return {
        heading,
        body: { raw, text, fence, lang, block, lines },
        size: utf8Len(heading) + utf8Len(block),
        rawBytes: raw.length,
      };
    });

  // tailBytes[k] = raw bytes of shown files after section k.
  const tailBytes = new Array<number>(sections.length + 1).fill(0);
  for (let k = sections.length - 1; k >= 0; k--)
    tailBytes[k] = tailBytes[k + 1]! + (k + 1 < sections.length ? sections[k + 1]!.rawBytes : 0);

  const cutLine = (count: number, bytes: number): string =>
    `[Cut at ${max} bytes: ${count} file${count === 1 ? '' : 's'} and ${bytes} bytes left out.]\n`;

  let out = head;
  let used = utf8Len(head);
  if (used + utf8Len(cutLine(0, 0)) > max)
    throw new DossierError(`buildDossier: caps.text_max_bytes ${max} cannot hold even the Dashboard block and the cut line`);

  let kept = 0;
  for (; kept < sections.length; kept++) {
    const section = sections[kept]!;
    const restCount = sections.length - kept - 1;
    const reserve = restCount === 0 ? 0 : utf8Len(cutLine(restCount, tailBytes[kept]!));
    if (used + section.size + reserve > max) break;
    out += section.body === null ? section.heading : `${section.heading}${section.body.block}`;
    used += section.size;
  }
  if (kept < sections.length) {
    const first = sections[kept]!;
    const restCount = sections.length - kept - 1;
    const after = tailBytes[kept]!;
    const part =
      first.body === null ? null : cutSection(first.heading, first.body, max - used, (hidden) => cutLine(restCount, after + hidden));
    out += part ?? cutLine(restCount + 1, after + first.rawBytes);
  }
  if (utf8Len(out) > max)
    throw new DossierError(`buildDossier: caps.text_max_bytes ${max} cannot hold even the Dashboard block and the cut line`);

  const doc = { schema: DOSSIER_SCHEMA, cover: 0, text: out.replace(/\n+$/, '\n'), images };
  const bytes = Buffer.from(canonicalJson(doc), 'utf8');
  if (bytes.length > DOSSIER_MAX_BYTES)
    throw new DossierError(`buildDossier: the dossier is ${bytes.length} bytes, over the ${DOSSIER_MAX_BYTES} one holds`);
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}
