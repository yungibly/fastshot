// Finds Playwright (the project's, then a global one, then our own optional dependency) and a Chromium that it can start.
import { createRequire } from 'node:module';
import { join, dirname, basename, delimiter } from 'node:path';
import { fileURLToPath } from 'node:url';
import { homedir } from 'node:os';
import { readdirSync, existsSync, realpathSync } from 'node:fs';

// Folders are searched by hand: Node's own lookup also takes NODE_PATH and global folders, which would then win over a project
// that has only @playwright/test, with another version and so another browser.
const upward = dir => { const all = []; for (let d = dir; ; d = dirname(d)) { if (basename(d) !== 'node_modules') all.push(join(d, 'node_modules')); if (d === dirname(d)) return all; } };
const find = (folders, name) => { for (const f of folders) { const p = join(f, name); if (existsSync(join(p, 'package.json'))) try { return realpathSync(p); } catch { /* a broken link */ } } return null; };
/** The folder of playwright-core, also when only playwright or @playwright/test is installed there. */
function core(folders, depth = 0) {
  const direct = find(folders, 'playwright-core'); if (direct) return direct;
  if (depth < 3) for (const name of ['playwright', '@playwright/test']) { const p = find(folders, name); if (p) return core(upward(p), depth + 1) || p; }
  return null;
}

export function* playwrights(cwd) {
  const seen = new Set(), prefix = process.env.npm_config_prefix;
  const globals = [...(process.env.NODE_PATH || '').split(delimiter), join(dirname(process.execPath), '..', 'lib', 'node_modules'), prefix && join(prefix, 'lib', 'node_modules'), join(homedir(), '.npm-global', 'lib', 'node_modules'), '/usr/local/lib/node_modules', '/usr/lib/node_modules'].filter(Boolean);
  for (const [where, folders] of [['project', upward(cwd)], ...globals.map(f => ['global', [f]]), ['own', upward(dirname(fileURLToPath(import.meta.url)))]]) {
    const path = core(folders); if (!path || seen.has(path)) continue; seen.add(path);
    yield { where, path, load: () => createRequire(join(path, '_.js'))(path) };
  }
}

/** Any Chromium on this machine, for a Playwright whose own version was never downloaded. Newest first. */
export function* browsers() {
  const roots = [process.env.PLAYWRIGHT_BROWSERS_PATH, join(homedir(), '.cache', 'ms-playwright'), join(homedir(), 'Library', 'Caches', 'ms-playwright')].filter(p => p && p !== '0');
  const list = (d, re) => { try { return readdirSync(d).filter(f => re.test(f)); } catch { return []; } };
  for (const re of [/^chromium_headless_shell-\d+$/, /^chromium-\d+$/]) for (const root of roots)
    for (const v of list(root, re).sort((a, b) => b.split('-')[1] - a.split('-')[1])) for (const sub of list(join(root, v), /^chrome-/))
      for (const exe of ['chrome-headless-shell', 'headless_shell', 'chrome', 'Chromium.app/Contents/MacOS/Chromium']) { const p = join(root, v, sub, exe); if (existsSync(p)) { yield realpathSync(p); break; } }
  for (const p of [process.env.CHROME_PATH, process.env.CHROME_BIN, '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']) if (p && existsSync(p)) yield realpathSync(p);
}
