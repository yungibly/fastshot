// shot TARGET... : parses, runs all shots of a call in one browser, writes the sheet and prints the report.
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs, peekOut, parseSizes, parseThemes, expandTarget, readSnippet, Usage, MAX_JOBS } from './args.mjs';
import { compile, harmless } from './snippet.mjs';
import { openBrowser, NoBrowser, endsIn, processor } from './driver.mjs';
import { createSlots } from './slots.mjs';
import { runJob } from './job.mjs';
import { arrange, arrangeChanges, compose } from './sheet.mjs';
import { report, uncut, findingKeys, clock } from './report.mjs';
import { targetLabels, join } from './labels.mjs';
import { Store, clearSheet, staleSheet, lastRun, OWN_SHEET } from './store.mjs';
import { session as asker } from './memory.mjs';
import { plain } from './text.mjs';

const SCOPE = ['page', 'context', 'shot', 'frames', 'wait', 'js', 'phone', 'theme', 'console'];
const LIMIT = () => 1000 * (Number(process.env.SHOT_MAX_SECONDS) || 100); // an agent's shell gives up after 120 s and would lose everything
let began = 0; const spent = () => performance.now() - began; // since the command was given
let waited = () => 0; // the part of it that went to waiting for the browsers of other runs
let stray = e => { console.error(e); process.exit(1); }; // what to do with an error that nobody waits for
for (const e of ['unhandledRejection', 'uncaughtException']) process.on(e, x => stray(x));
const phases = []; const phase = name => phases.push([name, spent()]);

/**
 * started: when the command was given, on performance.now()'s scale, for a process that stood ready before that.
 * waited(): the ms that this call has spent so far waiting for its turn among other runs. They do not count for the time limit.
 * A process that may serve another call after this one takes the result as {code, out, err, clean} with `end`, and gives what came on stdin with
 * `input`. Without them the result is printed, and this process ends. clean: nothing of this call is left but pages.
 */
export async function main(argv, { started = 0, waited: queue = () => 0, end, input } = {}) {
  began = started; waited = queue; phases.length = 0; let timing = '';
  // `shot ... | head` closes the pipe early. That is not an error.
  if (!end) { process.stdout.on('error', () => {}); process.stderr.on('error', () => {}); }
  const done = (code, text, to = process.stdout, clean = false) => (end ? end({ code, clean, out: to === process.stdout ? text : '', err: timing + (to === process.stderr ? text : '') }) : new Promise(() => { if (timing) process.stderr.write(timing); to.write(text, () => process.exit(code)); }));
  let cwd; try { cwd = process.cwd(); } catch { return done(2, 'shot: the working folder does not exist any more\n', process.stderr); }
  if (argv.includes('--help') || argv.includes('-h')) return done(0, examples());
  if (argv.includes('--version')) return done(0, `shot ${JSON.parse(ours('package.json')).version}\n`);
  if (argv[0] === 'guide') return done(0, ours('GUIDE.md'));
  try {
    if (peekOut(argv) === undefined) clearSheet(cwd); // before anything else can fail
    if (!argv.length) return done(2, examples(), process.stderr);
    const { code, text, clean } = await run(argv, cwd, input);
    if (process.env.SHOT_TIMING) timing = phases.map(([n, t], i) => `${n} ${Math.round(t - (phases[i - 1]?.[1] ?? 0))}`).join('  ') + '\n';
    return done(code, text, process.stdout, clean);
  } catch (e) {
    if (e instanceof Usage) return done(2, `shot: ${e.message}\n${staleSheet(cwd, peekOut(argv)) ? `note: ${peekOut(argv)} still shows an earlier run\n` : ''}`, process.stderr, true);
    if (e instanceof NoBrowser) return done(1, `no picture  ${e.message}\n`);
    return done(1, `no picture  ${plain(process.env.SHOT_DEBUG ? e?.stack : e?.message ?? e, 2000)}\n`);
  }
}

/** The options of this call as a plain record: what `again` repeats. */
function command(argv, cwd, input) {
  const o = parseArgs(argv), { again, changed, ...given } = o;
  let c = given, last = null;
  if (again) { last = lastRun(cwd, o.out); if (!o.targets.length) delete given.targets; c = { ...last.command, ...given }; }
  if (!c.targets?.length) throw new Usage('no page given\nexample: shot :5173');
  if (c.room !== undefined && !c.at?.trim()) throw new Usage("--room is the room around the element of --at, and there is none\nexample: shot :5173 --at '.card' --room 120");
  // Kept as text: stdin cannot be read again.
  if (c.do === '-') { c.do = readSnippet('-', cwd, input); if (!c.do.trim()) throw new Usage("--do - reads the snippet from stdin, and nothing came\nexample: shot :5173 --do - <<'E'"); }
  return { record: c, changed: !!changed, repeats: last };
}

async function run(argv, cwd, input) {
  phase('start');
  const { record: o, changed, repeats } = command(argv, cwd, input);
  const source = o.do ? readSnippet(o.do, cwd) : '', sizes = parseSizes(o.sizes ?? 'desktop,phone'), themes = parseThemes(o.themes ?? 'light');
  let compiled = null; if (source.trim()) try { compiled = compile(source, SCOPE); } catch (e) { if (!(e instanceof SyntaxError)) throw e; throw new Usage(`--do does not parse: ${e.message}`); }
  const targets = o.targets.flatMap(t => expandTarget(t, cwd));
  const total = targets.length * sizes.length * themes.length; if (total > MAX_JOBS) throw new Usage(`${targets.length} pages x ${sizes.length} sizes x ${themes.length} themes are ${total} shots. The limit is ${MAX_JOBS}\nexample: shot :5173 -s desktop`);
  const store = new Store(cwd, o.out), before = store.before, others = l => !!l && !!l.session && !!asker() && l.session !== asker();
  store.memory.begin(cwd, o.out, o);

  const names = targetLabels(targets), several = names.map((l, i) => names.filter(x => x === l).length > 1 ? `${l} ${names.slice(0, i + 1).filter(x => x === l).length}`.trim() : l);
  let over = false, jobs = targets.flatMap((target, i) => themes.flatMap(theme => sizes.map(size => ({ target, theme, size, parts: [sizes.length > 1 ? size.name : '', themes.length > 1 ? theme : '', targets.length > 1 ? several[i] : ''] }))));
  const opts = { at: o.at?.trim() || '', room: o.room === undefined ? undefined : +o.room, full: !!o.full, run: compiled, source: source.trim(), smooth: !!o.smooth, changed, themesGiven: o.themes !== undefined }, notes = [];
  if (store.moved) notes.push(store.moved === 'a link' ? '.shot in this folder is a link, or has one in it, so the sheet is in a temporary folder' : 'this folder cannot be written, so the sheet is in a temporary one');
  if (others(before) && !repeats) notes.push(`the run before this one (${clock(before.time)}) was from another session. If you work side by side, give each its own sheet: ${OWN_SHEET}`);
  const again = repeats && { time: repeats.time, other: others(repeats), command: spelled(o) };
  stray = e => { notes.push(`--do left a call unawaited that failed: ${plain(String(e?.message ?? e).split('\n')[0], 160)}`); };

  let session, browser, quit;
  try {
    const slot = createSlots(), limit = LIMIT(); let timer; const left = () => limit - (spent() - waited());
    // Without a page to open there is no need for a browser.
    if (jobs.some(j => j.target.url)) session = await openBrowser({ cwd });
    phase('browser');
    endsIn(left); const from = processor();
    browser = session?.browser; const env = { browser, kind: session?.kind, store };
    const late = new Promise(r => { (function check(ms) { timer = setTimeout(() => left() > 50 ? check(left()) : r('late'), ms); })(Math.max(1000, left())); });
    const gone = new Promise(r => { quit = () => r('gone'); session?.browser.on('disconnected', quit); });
    const why = await Promise.race([late, gone, Promise.all(jobs.map(j => slot(() => over ? null : runJob(j, opts, env))))]); clearTimeout(timer);
    // What is still going on must not change the report any more, and what has not begun does not begin.
    if (typeof why === 'string') { over = true; jobs = jobs.map(j => ({ ...j, shots: [...j.shots ?? []], errors: [...j.errors ?? []], logs: [...j.logs ?? []], notes: [...j.notes ?? []] })); }
    if (over) for (const j of jobs) if (j.stage !== 'done') { j.failure ??= { kind: 'stopped', text: why === 'gone' ? 'the browser ended by itself' : `after ${Math.round(limit / 1000)} s, while ${j.stage || 'waiting for its turn'}` }; }
    phase('shots'); const to = processor(), ran = to.ran - from.ran, share = ran / Math.max(1, ran + to.waited - from.waited);

    // A single shot is named after its size, everything else after what differs.
    const shots = jobs.flatMap(j => j.shots.map(s => Object.assign(s, { job: j })));
    for (const s of shots) if (!s.parts.some(Boolean)) s.parts = [s.job.size.name, ...s.parts.slice(1)];
    let sheet = null, problem, text = uncut(jobs);
    if (text) try { text = store.saveText('log', text); } catch (e) { text = null; notes.push(`what --do logged could not be saved whole: ${e.message}`); }
    if (shots.length && why !== 'gone') try {
      const about = s => shown(s.job.target, cwd).replace(/^https?:\/\//, ''), plan = changed && shots.some(s => s.changes) ? arrangeChanges(shots, about) : arrange(shots, about), image = await compose(plan.tiles, plan.layout, session);
      phase('sheet');
      // Baselines first: only pictures that show what was asked for. The single shots then are links to them.
      for (const s of shots) if (s.key && !s.job.failure && !s.settled?.busy) store.saveBaseline(s.key, s.pieces, s.base, { size: s.css, findings: s.frame ? [] : findingKeys(s.job, s), changed: s.changes?.map(c => c.at).filter(Boolean) ?? [] });
      const files = shots.map(s => s.pieces.map((p, i) => basename(store.saveSingle(join(s.parts) + (s.pieces.length > 1 ? ` ${i + 1}` : ''), p.png)))).map(f => f.length > 1 ? `${f[0]} to ${f.at(-1)}` : f[0]);
      store.saveSheet(image); sheet = { ...plan.layout, ...plan, path: store.sheet, files, note: plan.none ? 'nothing changed' : changed && shots.some(s => s.changes) ? 'before | after' : '' };
    } catch (e) { problem = `the sheet could not be made: ${e.message}`; }
    else problem = shots.length ? 'the browser ended by itself' : 'no page could be shot';
    store.prune();
    if (store.close()) notes.push(`another shot run used this sheet at the same time, so it may show that one's page. Give each its own: ${OWN_SHEET}`);
    await Promise.race([session?.close(), new Promise(r => setTimeout(r, 2000).unref())]); session = null;
    phase('saved');
    const code = !sheet || jobs.some(j => j.failure) ? 1 : 0;
    return { code, clean: !over && (!compiled || harmless(source, SCOPE)), text: report({ targets: targets.map(t => shown(t, cwd)), again, jobs, sheet, problem, text, share, opts, notes, files: sheet?.files, seconds: spent() / 1000, waited: waited() / 1000 }) };
  } finally { stray = () => {}; browser?.off('disconnected', quit); store.close(); await session?.close(); }
}

/** A target as the report names it: the address, or a file from this folder on. */
function shown({ url, raw }, cwd) {
  if (!url) return plain(raw, 100);
  const dir = pathToFileURL(cwd).href + '/'; let s = url.startsWith(dir) ? url.slice(dir.length) : url; try { s = decodeURI(s); } catch { /* as it is */ } return plain(s, 160);
}
const quoted = s => /^[\w.,:/@%+=~-]+$/.test(s) ? s : `'${s.replaceAll("'", `'\\''`)}'`;
/** The options as somebody would type them. */
const spelled = o => plain(['shot', ...o.targets.map(quoted), ...[['sizes', '-s'], ['themes', '-t'], ['at', '--at'], ['room', '--room'], ['out', '-o'], ['do', '--do']].flatMap(([k, f]) => o[k] === undefined ? [] : [f, quoted(o[k])]), ...['full', 'smooth'].filter(k => o[k]).map(k => `--${k}`)].join(' '), 240);

const ours = file => readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8');
/** The examples of the guide, so that both always say the same. */
function examples() {
  return 'shot TARGET... [--do JS] [--at SELECTOR [--room PX]] [--full] [-s SIZES] [-t THEMES] [--changed] [--smooth] [-o SHEET.png]\n\n' + ours('GUIDE.md').split('\n').filter(l => /^ {4}shot /.test(l)).map(l => l.slice(2)).join('\n') + '\n  shot guide                  how to use all of this. Read it once before the first use\n';
}
