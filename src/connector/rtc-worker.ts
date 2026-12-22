import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BulkLink, Direct, PathFailure } from '../shared/bulk-link.js';
import { candidateLine, dataOnly } from '../shared/rtc-path.js';

let workers = 0;
export function createWorkerPath(link: BulkLink, root = process.env.BRIDGE_INSTALL_ROOT): Direct | undefined {
  if (!root) return;
  const entry = join(root, 'build', 'connector', 'rtc-worker.cjs');
  if (!existsSync(entry)) return;
  let worker: Worker | undefined,
    ready = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  let attempt = '',
    incremental = false,
    candidates = 0;
  function close() {
    clearTimeout(timer);
    ready = false;
    attempt = '';
    const old = worker;
    worker = undefined;
    if (old) {
      workers--;
      void old.terminate().catch(() => {});
    }
  }
  function touch() {
    clearTimeout(timer);
    timer = setTimeout(() => lost('lost'), 95000);
    timer.unref();
  }
  function lost(reason: PathFailure) {
    const id = attempt;
    close();
    link.directLost();
    if (incremental && id) link.signal({ id, lost: reason });
  }
  return {
    warm() {},
    ready: () => ready,
    slow: (reason = 'slow') => lost(reason),
    close,
    signal(msg) {
      if (msg?.candidate) {
        if (worker && incremental && msg.id === attempt && candidateLine(msg.candidate) && candidates++ < 32)
          worker.postMessage({ candidate: msg.candidate });
        return;
      }
      if (!dataOnly(msg?.offer) || !/^[-a-f0-9]{36}$/.test(msg.id) || msg.id === attempt) return;
      if (Date.now() < next) {
        if (msg.trickle === 1) link.signal({ id: msg.id, lost: 'busy' });
        return;
      }
      next = Date.now() + 1000;
      if (worker) link.directLost();
      close();
      attempt = msg.id;
      incremental = msg.trickle === 1;
      candidates = 0;
      if (workers >= 2) return lost('busy');
      try {
        const current = (worker = new Worker(entry, {
          env: {},
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 96 },
        }));
        workers++;
        timer = setTimeout(() => lost('ice'), 15000);
        timer.unref();
        const onLoss = () => {
          if (current === worker) lost(ready ? 'lost' : 'ice');
        };
        current.on('error', onLoss);
        current.on('exit', onLoss);
        current.on('message', (data) => {
          if (worker !== current) return;
          if (data === 'failed') return onLoss();
          if (data === 'ready') {
            ready = true;
            touch();
          } else if (data instanceof Uint8Array) {
            touch();
            link.receive(data, true);
          } else if (dataOnly(data?.answer) || (incremental && candidateLine(data?.candidate))) link.signal(data);
        });
        current.postMessage({ id: msg.id, offer: msg.offer, trickle: msg.trickle, backup: msg.backup === true });
      } catch {
        lost('ice');
      }
    },
    send(packet) {
      if (!ready || !worker) return false;
      try {
        touch();
        worker.postMessage(packet);
        return true;
      } catch {
        lost('lost');
        return false;
      }
    },
  };
}
