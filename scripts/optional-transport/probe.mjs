import { chromium } from '../../build/mobile-tests/node_modules/playwright-core/index.mjs';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';
const entry = resolve('build/rtc-test/build/connector/rtc-worker.cjs');
await build({
  entryPoints: ['scripts/optional-transport/rtc-worker.ts'],
  bundle: true,
  platform: 'node',
  target: 'node24',
  outfile: entry,
  legalComments: 'linked',
});
const bundle = await build({
  stdin: {
    contents: "import {createBrowserPath} from './src/shared/rtc-path';window.createBrowserPath=createBrowserPath",
    resolveDir: process.cwd(),
  },
  bundle: true,
  write: false,
});
const browser = await chromium.launch({
  executablePath: process.env.CHROME_BIN || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const worker = new Worker(entry, { env: {}, execArgv: [] });
try {
  const page = await browser.newPage();
  await page.route('https://localhost/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<html></html>' }),
  );
  await page.goto('https://localhost/');
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const start = performance.now();
  function phase(event) {
    console.log(Math.round(performance.now() - start), event);
  }
  await page.exposeFunction('offer', (data) => {
    phase(data.offer ? 'offer' : 'candidate to worker');
    worker.postMessage(data);
  });
  worker.on('message', (data) => {
    if (data instanceof Uint8Array) {
      worker.postMessage(data);
      return;
    }
    if (typeof data === 'string') phase('worker ' + data);
    else {
      phase(data.answer ? 'answer' : 'candidate to browser');
      void page.evaluate((answer) => window.peer.signal(answer), data);
    }
  });
  page.on('pageerror', (e) => console.log(e.message));
  const result = await page.evaluate(
    async ({ incremental, localOnly, large }) => {
      const start = performance.now(),
        timing = {};
      class ProbeConnection extends RTCPeerConnection {
        constructor(opts) {
          super(localOnly ? { iceServers: [] } : opts);
          timing.created = Math.round(performance.now() - start);
        }
        async createOffer() {
          const result = await super.createOffer();
          timing.offered = Math.round(performance.now() - start);
          return result;
        }
        async setLocalDescription(offer) {
          await super.setLocalDescription(offer);
          timing.described = Math.round(performance.now() - start);
        }
      }
      let done = 0,
        valid = true;
      const payload = new Uint8Array(384 * 1024 + 38).map((_, i) => i % 251);
      const peer = (window.peer = window.createBrowserPath(
        {
          directLost() {},
          signal(value) {
            window.offer(value);
            return true;
          },
          receive(b) {
            valid = valid && b.length === payload.length && b.every((v, i) => v === payload[i]);
            done++;
          },
        },
        ProbeConnection,
      ));
      if (incremental) peer.signal({ support: 1, available: true });
      peer.warm();
      let sent = 0,
        readyMs = 0;
      const blocks = large ? 176 : 8;
      while (done < blocks && performance.now() - start < (large ? 90000 : 20000)) {
        while (sent < blocks && sent - done < (large ? 6 : 1) && peer.send(payload)) {
          if (++sent === 1) readyMs = Math.round(performance.now() - start);
        }
        await new Promise((r) => setTimeout(r, large ? 5 : 25));
      }
      return { incremental, localOnly, timing, readyMs, blocks, sent, done, valid, ms: performance.now() - start };
    },
    {
      incremental: process.env.RTC_LEGACY !== '1',
      localOnly: process.env.RTC_LOCAL_ONLY === '1',
      large: process.env.RTC_LARGE === '1',
    },
  );
  console.log(result);
  assert.ok(result.valid && result.done === result.blocks);
} finally {
  await worker.terminate();
  await browser.close();
}
