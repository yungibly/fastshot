// One page at one size in one theme: load it, run the snippet, take its pictures, collect what went wrong.
import { newPage, settle, capture, advance, everyFrame, evaluate, now, useful, within, step, hold, release } from './driver.mjs';
import { inspect, containers, scrollStep, reveal } from './inpage.mjs';
import { pageSource, settleValue } from './snippet.mjs';
import { sizeOf, flatColour, diff, stamp, stack } from './png.mjs';
import { EDGE } from './pack.mjs';
import { shotKey } from './store.mjs';
import { capturePieces, scrollPage } from './tall.mjs';
import { isPrivateHost, explainLoad } from './hosts.mjs';
import { explainStep, closest } from './failure.mjs';
import { plain } from './text.mjs';

const MARGIN = 24;           // CSS px around a close-up, if --room does not say
const MAX_PAGE = 40_000;     // device px that a full-page picture may be tall
const MAX_SHOTS = 80;
const MAX_LOGS = 2000;
const DRAWN = 2;             // goes up when the same page gives other pixels than before, so that no run is told of changes that nobody made

/**
 * job: {target: {url, raw}, size, theme, parts}. opts: {at, room, full, run, source, smooth}. env: {browser, kind, store}.
 * Fills in job.shots as it goes, so that a run that is cut short keeps what it has.
 */
export async function runJob(job, opts, env) {
  Object.assign(job, { shots: [], errors: [], logs: [], notes: [], failure: null, stage: 'loading' });
  if (job.target.error) { job.failure = { kind: 'not loaded', text: job.target.error }; return job; }
  const t = now(), u = useful(); job.waited = () => { const took = now() - t; return { took, lost: took - (useful() - u) }; }; // how long it had to wait for a processor
  let page, context;
  try {
    ({ page, context } = await load(job, opts, env));
    const cam = camera(job, opts, env, page);
    job.stage = 'waiting for the page to be ready';
    const first = await settle(page, { whole: !!opts.full });
    if (opts.run) { job.stage = 'running --do'; await everyFrame(page, true); await snippet(job, opts, page, context, cam); }
    if (!job.failure && !job.shots.length) { job.stage = 'taking the picture'; await cam.last(opts.run ? undefined : first); }
    job.landed = opts.run ? null : page.url();
  } catch (e) {
    job.failure ??= { kind: e.kind || 'no picture', text: plain(e.message, 300) };
  } finally {
    job.stage = 'done'; job.closing = true; const all = job.waited(); job.waited = () => all;
    context?.close().catch(() => {});
  }
  return job;
}

async function load(job, opts, env) {
  const { target, size, theme } = job; let url = target.url, trust = false;
  for (;;) {
    const { page, context } = await newPage(env.browser, { ...size, scale: opts.at ? Math.max(2, size.scale) : size.scale, theme, baseURL: /^https?:/.test(url) ? url : undefined, trustAnyCertificate: trust, smooth: opts.smooth });
    listen(job, page);
    try { await within(page.goto(url, { waitUntil: 'commit', timeout: 0 }), 30_000, 'Timeout'); return { page, context }; } catch (e) {
      const u = new URL(url); context.close().catch(() => {}); job.errors.length = 0;
      if (!trust && /ERR_CERT_/.test(e.message) && await isPrivateHost(u.hostname)) { trust = true; job.notes.push(`the certificate of ${u.host} is not one that browsers trust. Accepted, because the host is private`); continue; }
      if (target.guessed && u.protocol === 'http:' && /ERR_(EMPTY_RESPONSE|INVALID_HTTP_RESPONSE|CONNECTION_RESET)/.test(e.message)) { u.protocol = 'https:'; url = u.href; job.notes.push(`${u.host} does not answer http. Opened with https`); continue; }
      throw Object.assign(new Error(await explainLoad(e, url)), { kind: 'not loaded' });
    }
  }
}

/** Errors of the page, as fields. Nothing here is printed without going through text.mjs. */
function listen(job, page) {
  const add = (kind, o) => { if (!job.closing && job.errors.length < 500) job.errors.push({ kind, ...o }); };
  page.on('pageerror', e => add('page error', { text: e?.message ? `${e.name && !e.message.startsWith(e.name) ? e.name + ': ' : ''}${e.message}` : String(e), where: place(e?.stack) }));
  page.on('console', m => { if (m.type() !== 'error' || /^Failed to load resource/.test(m.text())) return; const l = m.location(); add('console error', { text: m.text(), where: l?.url ? { url: l.url, line: (l.lineNumber ?? 0) + 1 } : null }); });
  page.on('requestfailed', r => { const why = r.failure()?.errorText || ''; if (!/ERR_ABORTED/.test(why) && !/\/favicon\.ico$/.test(r.url())) add('failed', { method: r.method(), url: r.url(), why: why.replace('net::', '') }); });
  page.on('response', r => {
    // The answer to the page itself goes to the top of the report, not among the requests that failed.
    if (r.request().isNavigationRequest() && r.frame() === page.mainFrame()) { job.status = r.status(); return; }
    if (r.status() >= 400 && !/\/favicon\.ico$/.test(r.url())) add('failed', { method: r.request().method(), url: r.url(), why: String(r.status()) });
  });
}
/** The first stack frame in the project's own code. */
function place(stack) {
  const all = [...String(stack || '').matchAll(/((?:https?|file):\/\/[^\s()]+?):(\d+):\d+/g)].map(m => ({ url: m[1], line: +m[2] }));
  return all.find(f => !/node_modules|\/@(vite|react)/.test(f.url)) || all[0] || null;
}

async function snippet(job, opts, page, context, cam) {
  const log = (...a) => settleValue(a).then(v => { if (job.logs.length < MAX_LOGS) job.logs.push(v); else job.unkept = (job.unkept || 0) + 1; });
  const scope = {
    page, context, phone: !!job.size.phone, theme: job.theme, shot: cam.shot, frames: cam.frames,
    wait: ms => { if (!Number.isFinite(+ms)) throw new Error(`wait() needs milliseconds, got ${typeof ms}`); return advance(page, +ms); },
    js: (s, ...v) => evaluate(page, Array.isArray(s) && s.raw ? pageSource(s, ...v) : String(s)),
    // A press right before frames() is where they begin. If it fails, or something else comes, time goes on as usual.
    step: async next => { step(page); if (next === 'frames') await hold(page, true).catch(() => {}); else if (next === 'failed') await release(page); }, console: { log, info: log, warn: log, error: log, debug: log },
  };
  try { job.result = await settleValue(await opts.run(scope)); await cam.idle(); } catch (e) {
    await cam.idle().catch(() => {});
    job.failure = { kind: '--do failed', statement: e?.statement, text: page.isClosed() ? 'the page is closed' : await explainStep(page, e) };
    // The picture of that moment: nothing is waited for.
    if (!page.isClosed()) { try { await cam.now('failed'); } catch (x) { job.failure.text += `. No picture: ${plain(x.message, 120)}`; } }
  }
}

function camera(job, opts, env, page) {
  const scale = opts.at ? Math.max(2, job.size.scale) : job.size.scale;
  let queue = Promise.resolve(), sets = 0;
  // One picture at a time, also when a snippet forgets an await inside its own function.
  const inTurn = f => (...a) => { const p = queue.then(() => f(...a)); queue = p.catch(() => {}); return p; };

  /** The first visible match of --at, scrolled into view, as a clip. */
  async function region(patient) {
    const all = page.locator(opts.at); let count = 0, hit = null;
    for (const start = useful(); ;) {
      count = await all.count();
      for (let i = 0; i < Math.min(count, 50) && !hit; i++) if (await all.nth(i).isVisible()) hit = all.nth(i);
      if (hit || !patient || useful() - start > 5000) break;
      await advance(page, 30);
    }
    if (!hit) { const near = count ? [] : await closest(page, `locator('${opts.at}')`); throw Object.assign(new Error(count ? `${count} elements match, none is visible` : 'nothing matches' + (near.length ? `. Close: ${near.join(', ')}` : '')), { kind: '--at failed' }); }
    const moved = await hit.evaluate(reveal); if (moved && !patient) await settle(page, { maxMs: 3000 });
    const box = await hit.evaluate(e => { const b = e.getBoundingClientRect(), v = visualViewport; return { x: b.x - v.offsetLeft, y: b.y - v.offsetTop, width: b.width, height: b.height }; }); if (!box?.width || !box.height) throw Object.assign(new Error('the element has no size'), { kind: '--at failed' });
    const view = await page.evaluate(() => { const d = document.documentElement, v = visualViewport; return { x: v.pageLeft, y: v.pageTop, w: v.width, h: v.height, ph: Math.max(d.scrollHeight, d.clientHeight) }; });
    const room = opts.room ?? MARGIN; let l = box.x - room, t = box.y - room, r = box.x + box.width + room, b = box.y + box.height + room; const { w: W, h: H } = view;
    // Too tall for the screen, and the page can scroll past it: in pieces. Otherwise the part that shows.
    if (!patient && box.height > H && view.ph > H && !await hit.evaluate(e => { for (; e; e = e.parentElement) if (getComputedStyle(e).position === 'fixed') return true; })) {
      l = Math.max(0, l + view.x); t = Math.max(0, t + view.y); r = Math.min(view.x + W, r + view.x); b = Math.min(view.ph, b + view.y, t + MAX_PAGE / scale); const c = rect(l, t, r, b);
      return { count, region: c, firstWithFixed: false, origin: [c.x, c.y] };
    }
    l = Math.max(0, l); t = Math.max(0, t); r = Math.min(W, r); b = Math.min(H, b); if (r - l < 1 || b - t < 1) throw Object.assign(new Error('the element cannot be scrolled into view'), { kind: '--at failed' });
    return { count, clip: rect(l, t, r, b), origin: [view.x + Math.floor(l), view.y + Math.floor(t)] };
  }

  async function wholePage() {
    const was = await page.evaluate(() => ({ x: visualViewport.pageLeft, y: visualViewport.pageTop }));
    for (let i = 1; await page.evaluate(scrollStep, i); i++) await advance(page, 30);
    await page.evaluate(scrollPage, was);
    await settle(page, { whole: true });
    const { page: [, tall], view: [vw, vh] } = await page.evaluate(inspect), h = Math.max(tall, vh), max = Math.min(30_000, Math.floor(MAX_PAGE / scale));
    if (h > max) job.notes.push(`the page is ${h}px tall. The picture stops at ${max}px`);
    return { region: { x: 0, y: 0, width: vw, height: Math.min(h, max) }, origin: [0, 0] };
  }

  async function take(name, { ready = true, area, frame, settled, full = opts.full, at = full && !opts.full ? '' : opts.at } = {}) {
    if (job.shots.length >= MAX_SHOTS) throw new Error(`more than ${MAX_SHOTS} pictures of one page`);
    if (ready) settled ??= await settle(page, { whole: !!full });
    if (settled?.reason === 'the page crashed' || settled?.reason === 'the page was closed') throw new Error(settled.reason);
    let missing = null;
    if (!area) try { area = at ? await region(false) : full ? await wholePage() : { origin: null }; } catch (e) { if (e.kind !== '--at failed' && !/selector|Unexpected token|strict mode/i.test(e.message)) throw e; missing = plain(e.message, 240); area = { origin: null }; }
    // An element that a model can read in one picture is one picture.
    const joined = list => at && list.length > 1 && list.reduce((h, png) => h + sizeOf(png).height, 0) <= EDGE && stack(list);
    const pngs = await (area.region ? capturePieces(page, area.region, { ...area, scale }).then(list => { const one = joined(list); return one ? [one] : list; }) : capture(page, area).then(png => [png])).then(list => list.map(png => stamp(png))).catch(e => { throw Object.assign(e, settled?.reason && !settled.settled && { message: `${e.message}. Before that: ${settled.reason}` }); });
    if (area.region && pngs.length) { const got = pngs.reduce((h, png) => h + sizeOf(png).height, 0) / scale / (sizeOf(pngs[0]).width / scale / area.region.width); if (got < area.region.height - 8) job.notes.push(`${name ? `${name}: ` : ''}the picture ends at ${Math.round(got)} of ${area.region.height}px, because the page does not scroll further`); }
    let top = 0; const pieces = pngs.map(png => { const { width, height } = sizeOf(png), p = { png, top, width: width / scale, height: height / scale }; top += p.height; return p; });
    const shot = { name, pieces, scale, css: [Math.round(pieces[0].width), Math.round(top)], close: !!at && !missing, full: !!full, status: job.status, count: area.count, settled, frame, parts: [...job.parts, name], findings: [], changes: null };
    if (missing) { job.failure ??= { kind: '--at failed', text: missing }; shot.missing = true; }
    job.shots.push(shot);
    if (frame) { if (env.kind === 'stepped') await compare(shot, area, at); return shot; } // real frames never repeat exactly
    const colours = new Set(pieces.map(p => flatColour(p.png))); if (colours.size === 1) shot.flat = [...colours][0];
    try { const r = await within(page.evaluate(inspect), 8000, 'no answer'); shot.page = r.page; shot.view = r.view; shot.inner = r.inner; shot.dark = r.dark; shot.findings = Array.isArray(r.findings) ? r.findings : []; } catch { shot.unchecked = true; }
    if (!job.failure) await compare(shot, area, at);
    return shot;
  }

  /** What changed since the last run that took this same picture. */
  async function compare(shot, area, at) {
    shot.key = shotKey([DRAWN, process.env.SHOT_BROWSER_ARGS || '', job.target.url, job.size.width, job.size.height, scale, job.theme, at && opts.room !== undefined ? `${at} ${opts.room}` : at || '', shot.full, opts.source || '', shot.name, shot.frame ?? '']);
    const base = env.store.baseline(shot.key); if (!base) return;
    shot.base = base; const boxes = [], z = shot.view ? job.size.width / shot.view[0] : 1; // a phone may show the page shrunk
    shot.pieces.forEach((p, i) => { const q = base.pieces[i]; if (q && q.top === p.top && !q.png.equals(p.png)) boxes.push(...diff(q.png, p.png, scale).map(px => ({ px, piece: i }))); });
    boxes.sort((a, b) => b.px[2] * b.px[3] - a.px[2] * a.px[3]); shot.changes = boxes;
    if (base.size[1] !== shot.css[1]) shot.grown = Math.round((shot.css[1] - base.size[1]) / z);
    if (!boxes.length) { if (shot.pieces.length !== base.pieces.length) { const last = shot.pieces.at(-1); boxes.push({ px: [0, 0, last.width * scale, last.height * scale], piece: shot.pieces.length - 1 }); } return; }
    const o = area.origin || await page.evaluate(() => [visualViewport.pageLeft, visualViewport.pageTop]).catch(() => [0, 0]), css = boxes.slice(0, 6).map(({ px: [x, y, w, h], piece }) => [x / scale / z + o[0], (y / scale + shot.pieces[piece].top) / z + o[1], w / scale / z, h / scale / z].map(Math.round));
    const names = await within(page.evaluate(containers, css), 5000, 'no answer').catch(() => []);
    css.forEach((c, i) => Object.assign(shot.changes[i], { at: c, el: names?.[i]?.el, text: names?.[i]?.text, again: (base.changed || []).some(p => overlap(p, c)) }));
  }

  const used = new Map();
  const unique = n => { const k = used.get(n) || 0; used.set(n, k + 1); return k ? `${n} ${k + 1}` : n; };
  return {
    idle: () => queue,
    now: name => take(unique(name), { ready: false }),
    /** The picture at the end of a run without a snippet. */
    last: settled => take('', { settled }),
    /** shot("name"), shot("name", {fullPage: true}). The name may hold text from the page. */
    shot: inTurn(async (name, o) => {
      if (name && typeof name === 'object') [name, o] = [undefined, name];
      const wrong = Object.keys(o ?? {}).find(k => k !== 'fullPage' && k !== 'full'); if (wrong || (o !== undefined && typeof o !== 'object')) throw new Error(`shot() takes a name and {fullPage: true}, not ${wrong ? plain(wrong, 40) : typeof o}. For one element use --at, for a file of your own page.screenshot()`);
      const full = o?.fullPage ?? o?.full; await take(unique(name === undefined ? `shot ${job.shots.length + 1}` : plain(name, 60)), full === undefined ? {} : { full: !!full });
    }),
    frames: inTurn(async (n = 8, every = 100) => {
      n = Math.floor(+n); every = +every; if (!(n >= 1 && n <= 60) || !(every >= 0)) throw new Error('frames(n, everyMs) takes 1 to 60 pictures');
      // The page's time stands still for each picture, so that it shows exactly the moment in its name. Without a distance they come as fast as they can, and time is real.
      try {
        await (every ? hold : release)(page); const set = ++sets, area = opts.at ? await region(true) : { origin: null }, start = now();
        for (let i = 0; i < n; i++) { if (i && every) await advance(page, every); await take(`${sets > 1 ? `set ${set} ` : ''}${Math.round(every ? i * every : now() - start)}ms`, { ready: false, area, frame: `${set}.${i}` }); }
      } finally { await release(page); }
    }),
  };
}

const rect = (l, t, r, b) => ({ x: Math.floor(l), y: Math.floor(t), width: Math.max(1, Math.ceil(r) - Math.floor(l)), height: Math.max(1, Math.ceil(b) - Math.floor(t)) });
/** Mostly the same area: the smaller one lies at least half inside the other. */
const overlap = (p, q) => { const w = Math.min(p[0] + p[2], q[0] + q[2]) - Math.max(p[0], q[0]), h = Math.min(p[1] + p[3], q[1] + q[3]) - Math.max(p[1], q[1]); return w > 0 && h > 0 && w * h >= Math.min(p[2] * p[3], q[2] * q[3]) / 2; };
