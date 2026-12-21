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
  await page.exposeFunction('offer', (data) => worker.postMessage(data));
  worker.on('message', (data) => {
    if (data instanceof Uint8Array) {
      worker.postMessage(data);
      return;
    }
    if (typeof data === 'string') console.log('worker', data);
    else {
      console.log('answer', data.answer?.length);
      void page.evaluate((answer) => window.peer.signal(answer), data);
    }
  });
  page.on('pageerror', (e) => console.log(e.message));
  const result = await page.evaluate(async () => {
    let done = 0,
      valid = true;
    const payload = new Uint8Array(384 * 1024 + 38).map((_, i) => i % 251);
    const peer = (window.peer = window.createBrowserPath(
      {
        signal(value) {
          window.offer(value);
          return true;
        },
        receive(b) {
          valid = valid && b.length === payload.length && b.every((v, i) => v === payload[i]);
          done++;
        },
      },
      RTCPeerConnection,
    ));
    const start = performance.now();
    peer.warm();
    let sent = 0;
    while (done < 8 && performance.now() - start < 20000) {
      if (sent === done && peer.send(payload)) sent++;
      await new Promise((r) => setTimeout(r, 25));
    }
    return { sent, done, valid, ms: performance.now() - start };
  });
  console.log(result);
  assert.ok(result.valid && result.done === 8);
} finally {
  await worker.terminate();
  await browser.close();
}
