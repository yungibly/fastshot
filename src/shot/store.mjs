// The pictures on disk: the sheet, the single shots, and those that the next run compares with. What belongs to them in words
// is in memory.mjs.
//   .shot/sheet.png  .shot/NAME.png  .shot/log.txt (what the report had to cut)  .shot/.gitignore ("*")  .shot/last/  (a run with -o keeps its own .shot/last-HASH/)
// Two runs in one folder may overlap, so every file is written beside its place and renamed, each baseline is its own file,
// and nothing is read, changed and written back.
import { mkdirSync, renameSync, linkSync, copyFileSync, rmSync, lstatSync, readFileSync, readdirSync, existsSync, accessSync, constants } from 'node:fs';
import { join, resolve, dirname, basename, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { Usage } from './args.mjs';
import { Memory, named, possible, ours, hash, quiet, writeAtomic } from './memory.mjs';
import { stamp } from './png.mjs';
import { plain } from './text.mjs';

const KEEP = 200; // pictures to compare with, per folder
const CLAIM = 12 * 3600e3; // so long a sheet belongs to the folder it was last made from
export const OWN_SHEET = '-o .shot/NAME.png'; // a sheet of its own, in the project: a name in /tmp would be shared with every other project
let serial = 0;

/** The same bytes under a second name, without writing them again. Safe because no file is ever changed in place. */
function writeLink(from, path) {
  const tmp = join(dirname(path), `.tmp-${process.pid}-${++serial}`);
  try { try { linkSync(from, tmp); } catch { copyFileSync(from, tmp); } renameSync(tmp, path); } catch (e) { quiet(() => rmSync(tmp, { force: true })); throw e; }
}

/** mkdir -p. Node's own recursive mode never returns where the parent exists but refuses new folders, as in /proc. */
export function makeFolder(dir) {
  try { mkdirSync(dir); } catch (e) {
    if (e.code === 'EEXIST') return;
    if (e.code !== 'ENOENT' || existsSync(dirname(dir))) throw e;
    makeFolder(dirname(dir)); mkdirSync(dir);
  }
}

const isFolder = dir => !!quiet(() => lstatSync(dir).isDirectory());
/** A folder of ours that can be written: real (a link in a cloned repository could lead anywhere) and with its .gitignore. */
function own(dir) {
  makeFolder(dir);
  if (!isFolder(dir)) throw new Error('is a link');
  accessSync(dir, constants.W_OK);
  if (!existsSync(join(dir, '.gitignore'))) writeAtomic(join(dir, '.gitignore'), '*\n');
  return dir;
}
/** For a folder that cannot be written: a private place under the temporary folder, one per user and working folder. Null if somebody else could change it. */
function spare(cwd) {
  const uid = process.getuid?.() ?? 0, root = join(tmpdir(), `shot-sheets-${uid}`), s = quiet(() => lstatSync(root));
  return s && (!s.isDirectory() || (process.getuid && s.uid !== uid) || s.mode & 0o022) ? null : { root, dir: join(root, hash(cwd, 12)) };
}
function useSpare(cwd) {
  quiet(() => mkdirSync(join(tmpdir(), `shot-sheets-${process.getuid?.() ?? 0}`), { mode: 0o700 }));
  const s = spare(cwd); if (!s) throw new Error(`the temporary folder holds a shot-sheets folder that is not private to this user`);
  return own(s.dir);
}

/**
 * Step one of every run: remove the old sheet, so that a failed run can never show a stale picture. Only the one in our own
 * folder. A sheet named with -o goes once the arguments are known to be right, and only if shot made it.
 */
export function clearSheet(cwd) { for (const dir of [join(cwd, '.shot'), spare(cwd)?.dir]) if (dir && isFolder(dir)) quiet(() => rmSync(join(dir, 'sheet.png'))); }
/** The sheet of an earlier run that a wrong command with -o has left in place. */
export const staleSheet = (cwd, out) => out !== undefined && new Memory(resolve(cwd, out)).owns(resolve(cwd, out));

const within = (a, b) => a === b || a.startsWith(b + sep), related = (a, b) => within(a, b) || within(b, a);
const where = l => `${plain(l.cwd, 200)} at ${new Date(l.time).toTimeString().slice(0, 5)}`;
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

export class Store {
  constructor(cwd, out) {
    this.cwd = cwd; this.out = out; this.moved = '';
    // Both folders have to be real ones: a link in a cloned repository could lead anywhere.
    const last = out === undefined ? 'last' : `last-${hash(resolve(cwd, out), 12)}`, use = dir => { this.dir = own(dir); this.state = join(dir, last); this.shared = join(dir, 'last'); makeFolder(this.state); if (!isFolder(this.state)) throw new Error('is a link'); };
    try { use(join(cwd, '.shot')); } catch (e) { use(useSpare(cwd)); this.moved = e.message === 'is a link' ? 'a link' : 'not writable'; }
    this.sheet = out === undefined ? join(this.dir, 'sheet.png') : resolve(cwd, out); this.memory = new Memory(this.sheet); const before = this.memory.last;
    this.runs = this.memory.folder ?? this.dir; // beside the memory of this sheet, so that runs from other folders see each other too
    if (out !== undefined) {
      if (this.moved === 'a link' && within(this.sheet, join(cwd, '.shot'))) throw new Usage(`-o ${out}: .shot in this folder is a link, or has one in it, and shot does not write through it. Choose another place\nexample: shot :5173 -o mine.png`);
      if (before?.cwd && !related(before.cwd, cwd) && Date.now() - before.time < CLAIM && (quiet(() => lstatSync(this.sheet)) || this.others().length)) throw new Usage(`-o ${out}: this sheet belongs to a run in ${where(before)}. Give yours a name in this folder\nexample: shot :5173 -o .shot/mine.png`);
      try { makeFolder(dirname(this.sheet)); accessSync(dirname(this.sheet), constants.W_OK); } catch (e) { throw new Usage(`-o ${out}: cannot write there (${e.code})`); }
      if (this.memory.owns(this.sheet)) quiet(() => rmSync(this.sheet)); else if (quiet(() => lstatSync(this.sheet))) throw new Usage(`-o ${out}: this file exists, and it is not a sheet that shot made there. Choose another name, or delete it first\nexample: shot :5173 -o .shot/mine.png`);
    }
    this.before = before;
    this.marker = join(this.runs, `run-${process.pid}`);
    writeAtomic(this.marker, this.sheet);
    this.clash = this.others().length > 0;
    if (!this.clash) this.#removeSingles();
    this.files = [];
    this.written = new Map(); // hash -> a file of this run or a baseline that holds these bytes
  }
  /** Runs that are writing the same sheet right now. */
  others() {
    return (quiet(() => readdirSync(this.runs)) || []).filter(f => {
      const pid = +f.match(/^run-(\d+)$/)?.[1]; if (!pid || pid === process.pid) return false;
      if (!alive(pid)) { quiet(() => rmSync(join(this.runs, f))); return false; }
      return quiet(() => readFileSync(join(this.runs, f), 'utf8')) === this.sheet;
    });
  }
  close() { this.clash ||= this.others().length > 0; if (this.files.length && !this.saved) this.memory.wrote(this.files); quiet(() => rmSync(this.marker)); return this.clash; }

  /** The single shots of the run before: only files that this tool wrote and nobody has touched since. */
  #removeSingles() { for (const f of this.memory.files) if (this.memory.owns(f)) quiet(() => rmSync(f)); }
  #stem() { return this.out === undefined ? '' : basename(this.sheet).replace(/\.png$/i, '') + '-'; }

  /** The place for a file of this run, beside the sheet. The label comes from page addresses and snippets, so it is reduced to plain letters. */
  #place(label, type) {
    const base = fileName(label); let name = base;
    // Outside of .shot a file of that name may belong to the project. In .shot it may be the sheet of another run.
    const place = () => join(dirname(this.sheet), `${this.#stem()}${name}.${type}`), taken = p => this.files.includes(p) || p === this.sheet || (!!quiet(() => lstatSync(p)) && !this.memory.owns(p) && (this.out !== undefined || ours(p, p)));
    for (let n = 2; taken(place()); n++) name = `${base}-${n}`;
    const path = place(); this.files.push(path); return path;
  }
  /** Saves one shot at full size. */
  saveSingle(label, png) {
    const id = hash(png), path = this.#place(label, 'png'), from = this.written.get(id);
    if (from) writeLink(from, path); else { writeAtomic(path, png); this.written.set(id, path); }
    return path;
  }
  saveText(label, text) { const path = this.#place(label, 'txt'); writeAtomic(path, text); return path; }
  saveSheet(image) { writeAtomic(this.sheet, stamp(image, this.sheet)); this.memory.wrote([this.sheet, ...this.files]); this.saved = true; }

  /** The picture and findings of the last run with the same page, size, theme and actions, or null. */
  baseline(key) {
    const own = [this.state, this.memory], folder = [this.shared, this.out === undefined ? null : new Memory(join(this.dir, 'sheet.png'))];
    for (const [dir, memory] of [own, folder]) {
      const info = memory?.finding(key); if (!Array.isArray(info?.pieces) || !isFolder(dir)) continue;
      const pieces = info.pieces.map((p, i) => ({ ...p, path: join(dir, `${key}-${i}.png`), png: quiet(() => readFileSync(join(dir, `${key}-${i}.png`))) }));
      if (pieces.every(p => p.png && hash(p.png) === p.id)) return { ...info, pieces }; // the files may be from two runs that overlapped
    }
    return null;
  }
  /** Call before saveSingle: pictures that did not change since the last run are not written at all, only linked. */
  saveBaseline(key, pieces, base, info) {
    const list = pieces.map((p, i) => {
      const id = hash(p.png), path = join(this.state, `${key}-${i}.png`), old = base?.pieces[i];
      if (old?.id === id && old.path === path) this.written.set(id, path);
      else if (this.written.has(id)) writeLink(this.written.get(id), path); else { writeAtomic(path, p.png); this.written.set(id, path); }
      return { id, top: p.top };
    });
    for (let i = pieces.length; i < (base?.pieces.length || 0); i++) quiet(() => rmSync(join(this.state, `${key}-${i}.png`), { force: true }));
    this.memory.find(key, { ...info, pieces: list, time: Date.now() });
  }
  /** Drops the oldest pictures to compare with, and those that nothing is known of any more. */
  prune() {
    const all = this.memory.keys, keep = new Set(all.slice(0, KEEP)); for (const k of all.slice(KEEP)) this.memory.forget(k);
    for (const f of quiet(() => readdirSync(this.state)) || []) { const key = /^([0-9a-f]{16})-\d+\.png$/.exec(f)?.[1], path = join(this.state, f); if (key && !keep.has(key) && (all.includes(key) || Date.now() - (quiet(() => lstatSync(path).mtimeMs) ?? 0) > 3600e3)) quiet(() => rmSync(path)); }
  }
}

export const shotKey = parts => hash(JSON.stringify(parts));

export function fileName(label) {
  const s = label.normalize('NFKC').replace(/[^\p{L}\p{N}._]+/gu, '-').replace(/\.{2,}/g, '.').replace(/^[-.]+|[-.]+$/g, '');
  return [...s].slice(0, 60).join('').replace(/[-.]+$/, '') || 'shot';
}

/** The run that `shot again` repeats: with -o the one for that sheet and no other, else the folder's, else the only one there is. {command, session, time} */
export function lastRun(cwd, out) {
  const here = p => { const l = new Memory(p).last; return l?.cwd === cwd && l.command ? l : null; }, all = named(cwd);
  const plainly = here(join(cwd, '.shot/sheet.png')) ?? here(join(spare(cwd)?.dir ?? '/', 'sheet.png'));
  if (out !== undefined) {
    const sheet = resolve(cwd, out), l = here(sheet); if (l) return l;
    const other = new Memory(sheet).last, choice = [...(plainly ? ['shot again'] : []), ...all.slice(0, 3).map(l => `shot again -o ${l.out}`)];
    throw new Usage(`again -o ${out}: ${other ? `the last run for this sheet was in ${where(other)}, not in this folder` : 'no run in this folder has used this sheet'}. Give the whole command${choice.length ? `, or repeat another one: ${choice.join('  or  ')}` : ''}\nexample: shot :5173 -o .shot/mine.png`);
  }
  if (plainly) return plainly;
  if (all.length === 1) return all[0];
  if (all.length > 1) throw new Usage(`several earlier runs used -o. Say which one: ${all.slice(0, 4).map(l => `shot again -o ${l.out}`).join('  or  ')}`);
  throw new Usage(possible() ? `no earlier run in ${cwd}\nexample: shot :5173` : `shot has no private folder to remember a run in. Set SHOT_DIR to a folder that only you can enter\nexample: shot :5173`);
}
