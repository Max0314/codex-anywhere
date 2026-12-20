import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { AttachmentPicker } from '../web/src/attachment-picker.js';

test('file picker retries a failed page without dropping prior selections, and lets a user remove them', async () => {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);
  for (const [key, value] of Object.entries({ window, document, IS_REACT_ACT_ENVIRONMENT: true }))
    Object.defineProperty(globalThis, key, { configurable: true, value });
  const root = createRoot(document.querySelector('#root')!);
  let requests = 0;
  let selected: string[] = [];
  const click = async (sel: string) =>
    act(async () => {
      const button = document.querySelector(sel);
      assert.ok(button, sel);
      button.dispatchEvent(new window.Event('click', { bubbles: true }));
    });
  try {
    await act(async () =>
      root.render(
        createElement(AttachmentPicker, {
          session: 'a',
          sessions: [],
          timeline: [],
          items: [],
          urls: {},
          older: 'next',
          images: [{ path: '/a/test.gif' }],
          request: async <T>() => {
            if (++requests === 1) throw Error('unavailable');
            return { threadId: 'a', turns: [], nextCursor: null } as T;
          },
          add() {
            assert.fail('references should not upload');
          },
          cite: (files) => {
            selected = files.map((f) => f.path);
          },
          close() {},
        }),
      ),
    );
    await click('.picker-files button[aria-pressed]');
    await click('.picker-open');
    assert.ok(document.querySelector('.attachment-viewer'));
    assert.equal(document.querySelectorAll('.picked-files button').length, 1);
    await click('.attachment-viewer button.close-media');
    assert.equal(document.querySelector('.attachment-viewer'), null);
    await click('.picker-files > button:not([aria-pressed])');
    await click('.picker-files [role=alert] button');
    assert.equal(requests, 2);
    assert.equal(document.querySelectorAll('.picked-files button').length, 1);
    await click('.picked-files button');
    assert.equal(document.querySelectorAll('.picked-files button').length, 0);
    await click('.picker-files button[aria-pressed]');
    await click('button.primary');
    assert.deepEqual(selected, ['/a/test.gif']);
  } finally {
    await act(async () => root.unmount());
    for (const [key, desc] of saved)
      if (desc) Object.defineProperty(globalThis, key, desc);
      else Reflect.deleteProperty(globalThis, key);
  }
});
