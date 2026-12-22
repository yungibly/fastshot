// Explains why a statement of a snippet failed, in a line or two that let the agent write the right one.
import { candidates } from './inpage.mjs';
import { within } from './driver.mjs';
import { plain, quote, elementWith } from './text.mjs';

const pairs = s => { const t = ` ${s.toLowerCase()} `, m = new Map(); for (let i = 0; i < t.length - 1; i++) m.set(t.slice(i, i + 2), (m.get(t.slice(i, i + 2)) || 0) + 1); return m; };
export function similarity(a, b) {
  if (!a || !b) return 0;
  const p = pairs(a), q = pairs(b); let same = 0, all = 0;
  for (const [k, n] of p) { same += Math.min(n, q.get(k) || 0); all += n; } for (const n of q.values()) all += n;
  const x = a.toLowerCase(), y = b.toLowerCase(), swapped = x.length > 2 && x.length === y.length && [...x].sort().join() === [...y].sort().join();
  return 2 * same / all + (swapped || x.length > 2 && y.includes(x) || y.length > 2 && x.includes(y) ? .3 : 0);
}

/** What a locator was looking for: words of a text, or names of CSS. */
export function needle(locator) {
  const quoted = [...locator.matchAll(/(?:name|hasText):\s*(['"])(.*?)\1/g)].at(-1)?.[2] ?? locator.match(/getBy(?:Text|Label|Placeholder|Title|AltText|TestId)\((['"])(.*?)\1/)?.[2]; if (quoted) return { text: quoted };
  const css = locator.match(/locator\((['"])([\s\S]*)\1\)/)?.[2]?.replace(/\\(['"])/g, '$1') ?? locator;
  const text = css.match(/(?:^|>>\s*)text=\s*(.+)$/)?.[1] ?? css.match(/:(?:has-text|text|text-is)\(\s*(['"])(.*?)\1/)?.[2] ?? css.match(/\[(?:aria-label|placeholder|title|name|alt|value)[*^$~]?=\s*["']?([^"'\]]+)/)?.[1];
  if (text) return { text: text.replace(/^["']|["']$/g, '') };
  const names = [...css.matchAll(/[.#]([\w-]+)/g)].map(m => m[1]); if (names.length) return { css: names.at(-1) };
  return { css: css.match(/^[a-z][\w-]*/i)?.[0] || '' };
}

/** Up to three visible things that the locator may have meant. */
export async function closest(page, locator) {
  const want = needle(locator); let list;
  try { list = await within(page.evaluate(candidates), 3000, 'no answer'); } catch { return []; }
  const seen = new Set();
  return list.map(c => {
    const s = want.text ? similarity(want.text, c.text) : Math.max(similarity(want.css, c.id), ...c.cls.map(k => similarity(want.css, k)), c.el === want.css ? 1 : 0);
    return { ...c, score: s + (c.active ? .1 : 0) };
  }).filter(c => c.score > .45).sort((a, b) => b.score - a.score || a.text.length - b.text.length)
    .map(c => want.text ? quote(c.text, 40) : elementWith(c.el + (c.id ? '#' + c.id : c.cls.length ? '.' + c.cls.join('.') : ''), c.text))
    .filter(t => !seen.has(t) && seen.add(t)).slice(0, 3);
}

export async function explainStep(page, e) {
  const raw = String(e?.message ?? e).replace(/\x1b\[[\d;]*m/g, ''), lines = raw.split('\n').map(l => l.replace(/^\s*-\s*/, '').trim()).filter(Boolean), log = lines.slice(1);
  const strict = raw.match(/strict mode violation: ([\s\S]*?) resolved to (\d+) elements/); if (strict) return `${plain(strict[1], 100)} matches ${strict[2]} elements. Say which one, for example with .first() or a closer selector`;
  if (!/Timeout \d+ms exceeded/.test(raw)) return plain(lines[0], 240);
  const locator = log.map(l => l.match(/^waiting for ((?:locator|getBy|frameLocator)[\s\S]*?)(?: to be \w+)?$/)?.[1]).find(Boolean), seconds = `${Math.round(raw.match(/Timeout (\d+)ms/)[1] / 1000)} s`;
  const cover = log.map(l => l.match(/^(.*) intercepts pointer events/)?.[1]).find(Boolean); if (cover) return `another element covers it: ${quote(cover, 100)}`;
  if (locator) {
    const there = log.some(l => /locator resolved to/.test(l));
    if (!there) { const near = await closest(page, locator); return `nothing matches ${plain(locator, 100)} after ${seconds}` + (near.length ? `. Close: ${near.join(', ')}` : ''); }
    const why = log.map(l => l.match(/element is (not visible|not enabled|not stable|outside of the viewport)|element is not an? (.+)/)?.[0]).findLast(Boolean);
    return `${plain(locator, 100)} is there, but ${why ? why.replace('element is', 'it is').replace('not stable', 'still moving') : 'the action did not finish'} after ${seconds}`;
  }
  const event = raw.match(/while waiting for event "(\w+)"/)?.[1] || e.statement?.match(/\.(waitFor(?:Event|Response|Request|Navigation))\(/)?.[1];
  if (event) return `no ${event} within ${seconds}. Every statement is awaited, so start waiting and acting together: Promise.all([page.waitForEvent("popup"), page.click("a")])`;
  return plain(lines[0], 200);
}
