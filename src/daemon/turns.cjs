// Whose page is drawn next. A turn is one page of a `shot` call, from load to picture. The session with the fewest turns goes
// first, then the one that was served longest ago, and inside a session the same for its runs: one call for forty pages does not
// hold up a call for one, also when both come from helpers of one agent. After WAIT a page goes although no place is free or
// memory is short, but one page at a time for each run: a run that has a page open waits for its own pages, not for others.
'use strict';
const WAIT = 10e3;

class Turns {
  /** room(busy) says whether one more fits beside `busy` turns. */
  constructor({ room, now = Date.now, wait = WAIT }) { Object.assign(this, { room, now, wait, held: new Set(), queue: [], served: new Map(), serial: 0, timer: null, remote: null }); }

  /** Resolves to the turn once it is granted; turn.release() gives it back. Aborting the signal leaves the queue, or gives the turn back. */
  take({ session = '', cwd = '', pid = 0, until = this.now() + this.wait, since }, signal) {
    const turn = { session, run: `${session}/${pid}`, cwd, pid, asked: this.now(), since: null, until };
    return new Promise((resolve, reject) => {
      turn.grant = () => { turn.since = since || this.now(); this.held.add(turn); this.serial++; this.served.set(session, this.serial).set(turn.run, this.serial); resolve(turn); };
      turn.release = () => {
        if (this.held.delete(turn)) { turn.link?.destroy(); this.next(); return; }
        const i = this.queue.indexOf(turn); if (i >= 0) { this.queue.splice(i, 1); turn.link?.destroy(); reject(new Error('gave up waiting')); }
      };
      if (signal?.aborted) return reject(new Error('gave up waiting'));
      signal?.addEventListener('abort', turn.release, { once: true });
      if (since) return turn.grant(); // it is out already, by an older daemon
      this.queue.push(turn); if (this.remote) this.remote(turn); else this.next();
    });
  }

  give(turn) { const i = this.queue.indexOf(turn); if (i < 0) return; this.queue.splice(i, 1); turn.grant(); }
  /** Lets a turn through that waited long enough. */
  expire(turn) { if (turn.until <= this.now() && ![...this.held].some(h => h.run === turn.run)) this.give(turn); }

  next() {
    if (this.remote) return; clearTimeout(this.timer);
    for (const t of [...this.queue]) this.expire(t);
    while (this.queue.length && this.room(this.held.size)) {
      const count = (t, k) => [...this.held].filter(h => h[k] === t[k]).length, last = k => this.served.get(k) || 0;
      const rank = t => [count(t, 'session'), last(t.session), count(t, 'run'), last(t.run)], before = (a, b) => { const i = a.findIndex((n, i) => n !== b[i]); return i >= 0 && a[i] < b[i]; };
      this.give(this.queue.map(t => ({ t, rank: rank(t) })).reduce((a, b) => (before(b.rank, a.rank) ? b : a)).t);
    }
    if (this.served.size > 500) this.served = new Map([...this.served].slice(-100));
    if (this.queue.length) { this.timer = setTimeout(() => this.next(), Math.max(10, Math.min(500, ...this.queue.map(t => t.until - this.now()).filter(ms => ms > 0)))); this.timer.unref?.(); }
  }

  /** A newer daemon takes over: from now on `ask(turn)` gets every turn from it. First those that are held, so that nobody slips in before them. */
  hand(ask) {
    this.remote = ask; clearTimeout(this.timer);
    for (const t of this.queue) setTimeout(() => this.expire(t), Math.max(0, t.until - this.now()) + 20);
    Promise.all([...this.held].map(ask)).then(() => { for (const t of [...this.queue]) if (!t.link) ask(t); });
  }
}
module.exports = { Turns, WAIT };
