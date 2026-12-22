// What this machine knows about hosts and ports, to explain a page that does not load.
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { readFileSync } from 'node:fs';

const privateIP = ip => /^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|0\.0\.0\.0$)/.test(ip.replace(/^::ffff:/i, '')) || /^(::1$|f[cd]|fe[89ab])/i.test(ip);

/** True if every address of the host belongs to this machine or a private network. Only there is a home-made certificate normal. */
export async function isPrivateHost(host) {
  const h = host.replace(/^\[|\]$/g, '');
  if (isIP(h)) return privateIP(h);
  if (/(^|\.)localhost$/i.test(h)) return true;
  try { const all = await lookup(h, { all: true }); return all.length > 0 && all.every(a => privateIP(a.address)); } catch { return false; }
}

/** Ports in the range of development servers that something listens on (Linux only). */
export function listening() {
  const ports = new Set();
  for (const f of ['/proc/net/tcp', '/proc/net/tcp6']) try { for (const l of readFileSync(f, 'utf8').split('\n').slice(1)) { const c = l.trim().split(/\s+/); if (c[3] === '0A') ports.add(parseInt(c[1].split(':').pop(), 16)); } } catch { /* not Linux */ }
  return [...ports].filter(p => p >= 3000 && p < 10000).sort((a, b) => a - b);
}

export async function explainLoad(e, url) {
  const m = String(e.message), u = new URL(url), port = u.port || (u.protocol === 'https:' ? 443 : 80);
  if (/ERR_CONNECTION_REFUSED/.test(m)) { const open = await isPrivateHost(u.hostname) ? listening() : []; return `nothing is listening on ${u.hostname}:${port}` + (open.length ? `. Ports in use here: ${open.slice(0, 8).join(', ')}` : ''); }
  if (/ERR_UNSAFE_PORT/.test(m)) return `browsers refuse to open port ${port}. Use another one`;
  if (/ERR_NAME_NOT_RESOLVED/.test(m)) return `no host is called ${u.hostname}`;
  if (/ERR_FILE_NOT_FOUND/.test(m)) return 'there is no such file';
  if (/ERR_CERT_/.test(m)) return `the certificate of ${u.hostname} is not valid (${m.match(/ERR_CERT_\w+/)[0]}), and this is not a private host`;
  if (/Download is starting/.test(m)) return 'this address is a download, not a page';
  if (/Timeout/.test(m)) return 'no answer within 30 s';
  return m.match(/net::(ERR_\w+)/)?.[1] || m.split('\n')[0];
}
