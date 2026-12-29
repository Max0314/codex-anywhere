import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { useTimelineImages } from '../web/src/timeline-images.js';
import type { BridgeRequest } from '../web/src/bridge-request-manager.js';

for (const recovery of ['wake', 'reconnect']) test(`image hook retries failures on ${recovery} while keeping successful images and isolating sessions`, async () => {
  const globals = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = globals.map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  const calls: string[] = [];
  let fail = true;
  let result: ReturnType<typeof useTimelineImages> | undefined;
  const request: BridgeRequest = (async (_action, payload) => {
    calls.push(String(payload.path));
    if (payload.path === '/failed.png' && fail) throw new Error('request_timeout');
    return { mimeType: 'image/png', data: 'aA==', size: 1 };
  }) as BridgeRequest;
  function Harness({ scope, online, epoch }: { scope: string; online: boolean; epoch: number }) {
    result = useTimelineImages(scope, ['/ok.png', '/failed.png'].map((path) => ({ path, name: path })), online, epoch, request);
    return null;
  }
  const root = createRoot(document.getElementById('root')!);
  const render = (scope: string, online: boolean, epoch: number) => act(async () => {
    root.render(createElement(Harness, { scope, online, epoch }));
  });
  try {
    await render('one', true, 1);
    assert.ok(result!.attachmentUrls['/ok.png']);
    assert.equal(result!.attachmentUrls['/failed.png'], '');
    await render('one', true, 1);
    assert.equal(calls.length, 3, 'one timeout retry, no rerender loop');
    fail = false;
    if (recovery === 'wake') {
      await act(async () => result!.retryVisibleImages());
    } else {
      await render('one', false, 1);
      await render('one', true, 2);
    }
    assert.deepEqual(calls, ['/ok.png', '/failed.png', '/failed.png', '/failed.png']);
    assert.ok(result!.attachmentUrls['/failed.png']);
    await act(async () => result!.retryVisibleImages());
    assert.equal(calls.length, 4, 'reconnect and wake retain successful image bytes');
    await render('two', false, 2);
    assert.deepEqual(result!.attachmentUrls, {}, 'another session cannot display the first session cache');
    await render('two', true, 2);
    assert.equal(calls.length, 6);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('history images request only thumbnails near the viewport and keep the existing concurrency limit', async () => {
  const keys = ['window', 'document', 'IntersectionObserver', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  let intersection: (entries: { target: Element; isIntersecting: boolean }[]) => void = () => {};
  let observedRoot: Element | Document | null | undefined;
  class Observer {
    constructor(callback: typeof intersection, options: IntersectionObserverInit) {
      intersection = callback;
      observedRoot = options.root;
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  for (const [key, value] of [['window', window], ['document', document], ['IntersectionObserver', Observer],
    ['IS_REACT_ACT_ENVIRONMENT', true]] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const attachments = [1, 2, 3, 4, 5].map(number => ({ path: `/${number}.png`, name: `${number}.png` }));
  const calls: string[] = [];
  const settle: (() => void)[] = [];
  const request = (async (_action, payload) => {
    calls.push(String(payload.path));
    await new Promise<void>(resolve => settle.push(resolve));
    return { mimeType: 'image/png', data: 'aA==' };
  }) as BridgeRequest;
  let result: ReturnType<typeof useTimelineImages> | undefined;
  function Harness() {
    result = useTimelineImages('history', attachments, true, 1, request);
    return createElement('div', { className: 'message-list' }, attachments.map(({ path }) =>
      createElement('figure', { key: path, ref: (node: HTMLElement | null) => node ? result!.observeImage(path, node) : undefined })));
  }
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => root.render(createElement(Harness)));
    assert.equal(observedRoot, document.querySelector('.message-list'));
    assert.deepEqual(calls, []);
    const figures = [...document.querySelectorAll('figure')];
    await act(async () => intersection(figures.map((target, index) => ({ target, isIntersecting: index > 0 }))));
    assert.deepEqual(calls, ['/2.png', '/3.png', '/4.png']);
    await act(async () => settle[0]());
    await act(async () => result!.retryVisibleImages());
    assert.deepEqual(calls, ['/2.png', '/3.png', '/4.png', '/5.png']);
    await act(async () => settle.slice(1).forEach(resolve => resolve()));
    assert.equal(result!.attachmentUrls['/1.png'], undefined);
    assert.ok(result!.attachmentUrls['/5.png']);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
