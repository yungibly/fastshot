// Compiles a --do snippet so that a forgotten `await` cannot matter: outside nested functions every call is awaited.
//   page.click("text=Send"); shot()                 -> both awaited, in order
//   if (page.locator(".x").isVisible()) ...         -> the test is awaited too, or it would always be true
//   console.log(page.title())                       -> so are arguments, operands and `a().b()` chains
// Left alone, because the author handles the promise: elements of Promise.all([...]) and friends, `x().then(...)`, and a
// variable that the snippet later awaits itself (`const popup = page.waitForEvent("popup"); ...; await popup`).
// The value of the last expression statement is the result. Errors carry the source of the failing statement.
import { parse } from 'acorn';

const AsyncFunction = (async () => {}).constructor;
const isFunction = n => /Function|Class/.test(n.type);
const children = n => Object.values(n).flat().filter(v => v && typeof v.type === 'string');
const promiseCall = n => n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object.name === 'Promise';
const THEN = new Set(['then', 'catch', 'finally']);

// Statements that start something in the page, and the call that films it.
const INPUT = /^(click|dblclick|tap|hover|press|pressSequentially|type|fill|check|uncheck|setChecked|selectOption|dispatchEvent|focus|down|up|move|wheel|insertText|dragTo|dragAndDrop)$/;
const bare = n => n?.type === 'ExpressionStatement' ? n.expression.type === 'AwaitExpression' ? n.expression.argument : n.expression : null;
const films = n => bare(n)?.callee?.name === 'frames', starts = n => INPUT.test(bare(n)?.callee?.property?.name) || bare(n)?.tag?.name === 'js';
/** The inputs that come right before frames(...). */
function beforeFrames(ast) {
  const all = new Set(), last = n => { if (n?.type === 'BlockStatement') last(n.body.at(-1)); else if (n?.type === 'IfStatement') { last(n.consequent); last(n.alternate); } else if (starts(n)) all.add(n); };
  (function walk(n) { for (const list of [n.body, n.consequent]) if (Array.isArray(list)) list.forEach((s, i) => { if (films(list[i + 1])) last(s); }); children(n).forEach(walk); })(ast); return all;
}

/** Names that the snippet treats as promises itself. */
function promised(ast) {
  const names = new Set();
  const take = n => { if (!n) return; if (n.type === 'Identifier') names.add(n.name); else if (n.type === 'ArrayExpression') n.elements.forEach(take); else if (n.type === 'SpreadElement') take(n.argument); };
  (function walk(n) {
    if (n.type === 'AwaitExpression') take(n.argument);
    if (promiseCall(n)) n.arguments.forEach(take);
    if (n.type === 'MemberExpression' && THEN.has(n.property.name)) take(n.object);
    children(n).forEach(walk);
  })(ast);
  return names;
}

export function transform(src) {
  const ast = parse(src, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true });
  const open = new Map(), close = new Map(), theirs = promised(ast), filmed = beforeFrames(ast), last = ast.body.at(-1);
  const wrap = (n, a, b) => { open.set(n.start, (open.get(n.start) || '') + a); close.set(n.end, b + (close.get(n.end) || '')); };
  const optional = n => src.slice(n.start, n.end).includes('?.');

  // `keep` means that a promise is wanted here, so the call itself is not awaited.
  function expr(n, keep = false) {
    if (!n || isFunction(n)) return;
    switch (n.type) {
      case 'CallExpression': case 'TaggedTemplateExpression': case 'ImportExpression':
        if (!keep) wrap(n, '(await ', ')');
        return inside(n);
      case 'ChainExpression': // a?.b().c(): brackets in the middle would undo the short cut
        if (!keep) wrap(n, '(await ', ')');
        return chain(n.expression);
      case 'AwaitExpression': return expr(n.argument, true);
      case 'AssignmentExpression': expr(n.left); return expr(n.right, n.left.type === 'Identifier' && theirs.has(n.left.name));
      case 'ArrayExpression': return n.elements.forEach(e => expr(e, keep));
      case 'SpreadElement': return expr(n.argument, keep);
      case 'ConditionalExpression': expr(n.test); expr(n.consequent, keep); return expr(n.alternate, keep);
      case 'LogicalExpression': expr(n.left, keep); return expr(n.right, keep);
      default: children(n).forEach(c => expr(c));
    }
  }
  function inside(n) {
    if (n.type !== 'CallExpression') return children(n).forEach(c => expr(c));
    const c = n.callee, all = promiseCall(n);
    if (c.type === 'MemberExpression') { expr(c.object, !c.computed && THEN.has(c.property.name)); if (c.computed) expr(c.property); } else if (c.type !== 'Super') expr(c);
    n.arguments.forEach(a => expr(a, all));
  }
  function chain(n) {
    if (!optional(n)) return expr(n);
    if (n.type === 'CallExpression') { chain(n.callee); n.arguments.forEach(a => expr(a)); } else if (n.type === 'MemberExpression') { chain(n.object); if (n.computed) expr(n.property); } else children(n).forEach(c => expr(c));
  }
  // A place where an error should name its statement.
  // A statement must not start with a bracket: without a semicolon it would become a call of the line before.
  const step = (n, whole, film) => { if (!n || isFunction(n)) return; wrap(n, `${whole ? '' : '('}await __at(${n.start},${n.end},async()=>(`, `)${film ? ',"frames"' : ''}${whole ? ')' : '))'}`); expr(n); };

  (function statement(n) {
    if (!n || isFunction(n)) return;
    switch (n.type) {
      case 'ExpressionStatement':
        if (n === last) open.set(n.start, 'return ' + (open.get(n.start) || ''));
        return step(n.expression, true, filmed.has(n));
      case 'VariableDeclaration':
        for (const d of n.declarations) {
          if (!d.init || isFunction(d.init)) continue;
          if (d.id.type === 'Identifier' && theirs.has(d.id.name)) wrap(d.init, '__held(', ')'); else step(d.init);
        }
        return;
      case 'ReturnStatement': case 'ThrowStatement': return step(n.argument);
      case 'IfStatement': step(n.test); statement(n.consequent); return statement(n.alternate);
      case 'WhileStatement': case 'DoWhileStatement': step(n.test); return statement(n.body);
      case 'ForStatement': if (n.init?.type === 'VariableDeclaration') statement(n.init); else step(n.init); step(n.test); step(n.update); return statement(n.body);
      case 'ForOfStatement': case 'ForInStatement': step(n.right); return statement(n.body);
      case 'SwitchStatement': step(n.discriminant); return n.cases.forEach(c => c.consequent.forEach(statement));
      default: children(n).forEach(statement);
    }
  })(ast);

  let out = '';
  const spots = [...new Set([...open.keys(), ...close.keys()])].sort((a, b) => a - b);
  let at = 0;
  for (const p of spots) { out += src.slice(at, p) + (close.get(p) || '') + (open.get(p) || ''); at = p; }
  return out + src.slice(at);
}

/** Returns run(scope). scope.step(), if there is one, is called before every statement, with 'frames' if it is an input and frames() is next, and with 'failed' after one that failed. Throws SyntaxError with a readable position for a snippet that does not parse. */
export function compile(src, names) {
  let code;
  try { code = transform(src); } catch (e) {
    if (!(e instanceof SyntaxError) || !e.loc) throw e;
    const line = src.split('\n')[e.loc.line - 1] ?? '', from = Math.max(0, e.loc.column - 60);
    throw new SyntaxError(`${e.message.replace(/\s*\(\d+:\d+\)$/, '')} at line ${e.loc.line}\n  ${line.slice(from, from + 120)}\n  ${' '.repeat(e.loc.column - from)}^`);
  }
  // The inner function lets a snippet declare its own `context`, `phone` and so on.
  const f = new AsyncFunction('__at', '__held', ...names, `return (async () => {\n${code}\n})()`);
  const at = step => async (a, b, run, next) => {
    try { await step?.(next); return await run(); } catch (e) {
      await step?.('failed');
      const err = e instanceof Error || (e && typeof e === 'object') ? e : new Error(String(e));
      err.statement ??= src.slice(a, b);
      throw err;
    }
  };
  const held = p => { p?.catch?.(() => {}); return p; };
  return scope => f(at(scope.step), held, ...names.map(k => scope[k]));
}

// What a snippet can use without leaving anything behind in this process or in the browser: all the rest goes with its pages.
const PASSING = new Set('undefined NaN Infinity Object Array String Number Boolean BigInt Symbol Math JSON Date RegExp Map Set Promise Error TypeError parseInt parseFloat isNaN isFinite encodeURIComponent decodeURIComponent URL URLSearchParams Buffer fetch setTimeout clearTimeout structuredClone performance'.split(' '));
const LASTING = /^(browser|newCDPSession|constructor|prototype|__\w+__)$/, IN_PAGE = /^(evaluate|evaluateAll|evaluateHandle|waitForFunction|addInitScript|\$eval|\$\$eval)$/;
/**
 * False if the snippet could change something that outlives its pages: it names anything but `names`, its own variables and the harmless
 * part of the language, or a way to the browser as a whole. A function that Playwright runs inside the page may do what it likes there.
 */
export function harmless(src, names) {
  const own = new Set(names), used = new Set(); let fine = true;
  const key = n => { if (LASTING.test(n.name ?? n.value)) fine = false; }, root = n => (n.type === 'MemberExpression' ? root(n.object) : n.name);
  const bind = p => {
    if (!p) return; if (p.type === 'Identifier') own.add(p.name); else if (p.type === 'AssignmentPattern') bind(p.left); else if (p.type === 'RestElement') bind(p.argument);
    else if (p.type === 'ArrayPattern') p.elements.forEach(bind); else if (p.type === 'ObjectPattern') p.properties.forEach(q => bind(q.value ?? q));
  };
  (function walk(n) {
    if (!n) return;
    switch (n.type) {
      case 'Identifier': used.add(n.name); return;
      case 'ThisExpression': case 'ImportExpression': case 'MetaProperty': case 'WithStatement': fine = false; return;
      case 'MemberExpression': walk(n.object); if (n.computed) walk(n.property); if (!n.computed || n.property.type === 'Literal') key(n.property); return;
      case 'Property': case 'PropertyDefinition': case 'MethodDefinition': if (n.computed) walk(n.key); else key(n.key); return walk(n.value);
      case 'LabeledStatement': return walk(n.body);
      case 'BreakStatement': case 'ContinueStatement': return;
      case 'AssignmentExpression': case 'UpdateExpression': if (PASSING.has(root(n.left ?? n.argument))) fine = false; break;
      case 'VariableDeclarator': bind(n.id); break;
      case 'CatchClause': bind(n.param); break;
      case 'CallExpression': if (IN_PAGE.test(n.callee.property?.name)) { walk(n.callee); return n.arguments.forEach(a => { if (!isFunction(a)) walk(a); }); } break;
      default: if (isFunction(n)) { bind(n.id); n.params?.forEach(bind); }
    }
    children(n).forEach(walk);
  })(parse(src, { ecmaVersion: 'latest', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true }));
  return fine && [...used].every(n => own.has(n) || PASSING.has(n));
}

/** Source for the page from js`...`. Values in ${} arrive as data, so js`setName(${name})` needs no quotes. */
export function pageSource(strings, ...values) {
  const raw = strings.raw.map(s => s.replace(/\\([`$])/g, '$1'));
  return raw.reduce((out, s, i) => out + (values[i - 1] === undefined ? 'undefined' : JSON.stringify(values[i - 1])) + s);
}

/** Waits for promises anywhere in plain arrays and objects, so [page.title(), page.url()] prints as text. */
export async function settleValue(v, depth = 0) {
  v = await v;
  if (depth > 4 || !v || typeof v !== 'object') return v;
  if (Array.isArray(v)) return Promise.all(v.map(x => settleValue(x, depth + 1)));
  if (Object.getPrototypeOf(v) !== Object.prototype) return v;
  return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await settleValue(x, depth + 1)])));
}
