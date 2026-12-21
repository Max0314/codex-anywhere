import { Worker } from 'node:worker_threads';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BulkLink, Direct } from '../shared/bulk-link.js';
import { dataOnly } from '../shared/rtc-path.js';

let workers = 0;
export function createWorkerPath(link: BulkLink, root = process.env.BRIDGE_INSTALL_ROOT): Direct | undefined {
  if (!root) return;
  const entry = join(root, 'build', 'connector', 'rtc-worker.cjs');
  if (!existsSync(entry)) return;
  let worker: Worker | undefined,
    ready = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let next = 0;
  function close() {
    clearTimeout(timer);
    ready = false;
    const old = worker;
    worker = undefined;
    if (old) {
      workers--;
      void old.terminate().catch(() => {});
    }
  }
  function touch() {
    clearTimeout(timer);
    timer = setTimeout(close, 95000);
    timer.unref();
  }
  return {
    warm() {},
    slow() {
      next = Date.now() + 30000;
      close();
    },
    close,
    signal(msg) {
      if (!dataOnly(msg?.offer) || !/^[-a-f0-9]{36}$/.test(msg.id) || Date.now() < next) return;
      next = Date.now() + 5000;
      close();
      if (workers >= 2) return;
      try {
        const current = (worker = new Worker(entry, {
          env: {},
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 96 },
        }));
        workers++;
        timer = setTimeout(close, 15000);
        timer.unref();
        const lost = () => {
          if (current === worker) close();
        };
        current.on('error', lost);
        current.on('exit', lost);
        current.on('message', (data) => {
          if (worker !== current) return;
          if (data === 'failed') return close();
          if (data === 'ready') {
            ready = true;
            touch();
          } else if (data instanceof Uint8Array) {
            touch();
            link.receive(data, true);
          } else if (dataOnly(data?.answer)) link.signal(data);
        });
        current.postMessage({ id: msg.id, offer: msg.offer });
      } catch {
        close();
      }
    },
    send(packet) {
      if (!ready || !worker) return false;
      try {
        touch();
        worker.postMessage(packet);
        return true;
      } catch {
        close();
        return false;
      }
    },
  };
}
