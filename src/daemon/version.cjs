// A number that grows with every release and, while the code is being worked on, with every saved file. The newest daemon wins.
'use strict';
const fs = require('node:fs'), path = require('node:path');
const [a, b, c] = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8')).version.split('.').map(n => parseInt(n, 10) || 0);
let saved = 0; for (const d of ['.', '../shot']) for (const f of fs.readdirSync(path.join(__dirname, d))) if (/\.[cm]js$/.test(f)) saved = Math.max(saved, Math.floor(fs.statSync(path.join(__dirname, d, f)).mtimeMs / 1000));
module.exports = (a * 1e4 + b * 100 + c) * 1e10 + saved;
