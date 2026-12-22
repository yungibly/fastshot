// What shot remembers between runs: for each sheet the last command, the files that were written, and the findings that the next
// run compares with. It lives in a private folder of the user and not in the project, for two reasons. `shot again` runs the code
// of the last --do, and a cloned repository must not be able to supply that. And only a file listed here is ever deleted or
// overwritten outside of .shot. The folder may be cleared at any time, for example by a logout. Then there is no earlier run, and the
// mark inside a picture tells whether it is one of ours.
import { mkdirSync, writeFileSync, renameSync, readFileSync, readdirSync, rmSync, lstatSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import paths from '../daemon/paths.cjs';
import { stamped } from './png.mjs';

const KEEP = 100; // sheets
export const hash = (s, n = 16) => createHash('sha256').update(s).digest('hex').slice(0, n);
export const quiet = f => { try { return f(); } catch { return undefined; } };
let serial = 0;
/** Writes beside the place and renames, so that nobody ever reads half a file. */
export function writeAtomic(path, data) {
  const tmp = join(dirname(path), `.tmp-${process.pid}-${++serial}`);
  try { writeFileSync(tmp, data, { flag: 'wx' }); renameSync(tmp, path); } catch (e) { quiet(() => rmSync(tmp, { force: true })); throw e; }
}

/** The private folder, or null. Beside the daemon's socket, which has the same needs. */
function root(env = process.env) {
  for (const dir of env.SHOT_DIR ? [env.SHOT_DIR] : new Set([paths.daemonDir(env), `/tmp/shot-${process.getuid?.()}`])) if (paths.privateDir(dir) && paths.privateDir(join(dir, 'sheets'))) return join(dir, 'sheets');
  return null;
}
const json = path => quiet(() => JSON.parse(readFileSync(path, 'utf8')));
/** Who is asking. The helpers of one session share its name, so only runs of different sessions can be told apart. */
export const session = (env = process.env) => env.SHOT_SESSION || env.CLAUDE_CODE_SESSION_ID || '';
/** Changes with every write, also with one that puts the same bytes there. */
const mark = path => quiet(() => { const s = lstatSync(path); return s.isFile() ? `${s.ino} ${s.size} ${s.mtimeMs}` : undefined; });
/** A picture of shot as it left it: with `path` the sheet that was written to that very path. */
export const ours = (file, path) => quiet(() => lstatSync(file).size < 1e8 && stamped(readFileSync(file), path)) === true;

export class Memory {
  constructor(sheet) { this.sheet = sheet; const r = root(); this.dir = r && join(r, hash(sheet, 20)); }
  #save(name, data) { if (this.dir && paths.privateDir(this.dir)) quiet(() => writeAtomic(join(this.dir, name), JSON.stringify(data))); }
  #load(name) { return this.dir ? json(join(this.dir, name)) : undefined; }

  /** The private folder for this sheet, made if needed, or null. */
  get folder() { return this.dir && paths.privateDir(this.dir) ? this.dir : null; }

  /** The run before: {cwd, sheet, out, command, session, time}. */
  get last() { return this.#load('run.json'); }
  /** command: the options as a plain record. */
  begin(cwd, out, command) { this.#save('run.json', { cwd, sheet: this.sheet, out, command, session: session(), time: Date.now() }); if (this.dir) tidy(dirname(this.dir), this.dir); }

  /** Is this the very file that shot wrote there? */
  owns(path) { const m = mark(path), known = this.#load('files.json')?.[path]; return !!m && (known ? known === m : ours(path, path === this.sheet ? path : undefined)); }
  get files() { return Object.keys(this.#load('files.json') || {}); }
  wrote(files) { this.#save('files.json', Object.fromEntries(files.map(f => [f, mark(f)]))); }

  finding(key) { return this.#load(`${key}.json`); }
  find(key, data) { this.#save(`${key}.json`, data); }
  forget(key) { if (this.dir) quiet(() => rmSync(join(this.dir, `${key}.json`), { force: true })); }
  /** Keys of the pictures it knows, newest first. */
  get keys() { return this.dir ? newest(this.dir, /^[0-9a-f]{16}\.json$/).map(f => f.slice(0, 16)) : []; }
}
const newest = (dir, like) => (quiet(() => readdirSync(dir)) || []).filter(f => like.test(f)).map(f => [quiet(() => lstatSync(join(dir, f)).mtimeMs) || 0, f]).sort((a, b) => b[0] - a[0]).map(x => x[1]);
function tidy(dir, own) { for (const f of newest(dir, /^[0-9a-f]{20}$/).slice(KEEP)) if (join(dir, f) !== own) quiet(() => rmSync(join(dir, f), { recursive: true, force: true })); }

/** Runs with a sheet of their own that were given in this folder. */
export function named(cwd) {
  const r = root(); if (!r) return [];
  return newest(r, /^[0-9a-f]{20}$/).map(f => json(join(r, f, 'run.json'))).filter(l => l?.cwd === cwd && l.out !== undefined);
}
export const possible = () => !!root();
