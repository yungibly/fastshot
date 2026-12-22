// The one place that limits how much browser work runs at once. createSlots() gives run(work), which starts `work` when a slot
// is free and settles as it does. On its own a call has its own slots. A daemon that knows of all calls on the machine puts
// its run() in their place.
import { availableParallelism } from 'node:os';

let shared = null;
export function useSlots(run) { shared = run; }

// A page in real time mostly waits. Six pages of a React dashboard on 4 cores took 7.8, 5.8 and 3.8 s with 2, 4 and 8 at once,
// and 17.6, 16.4 and 12.3 s of processor time, because pages that share a processor draw fewer frames while they wait.
export function createSlots(limit = Math.min(8, Math.max(4, 2 * availableParallelism()))) {
  if (shared) return shared;
  let busy = 0; const queue = [];
  const next = () => { while (busy < limit && queue.length) { busy++; queue.shift()(); } };
  return work => new Promise((resolve, reject) => {
    queue.push(() => Promise.resolve().then(work).then(resolve, reject).finally(() => { busy--; next(); }));
    next();
  });
}
