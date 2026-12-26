import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement, createRef, Fragment } from 'react';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { CreateSessionButton, MessageComposer } from '../web/src/message-composer.js';
import { createTextDraft } from '../web/src/text-draft.js';

test('draft edits stay in the composer and cannot leave send or the first message button stale', async () => {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  const frames = new Map<number, FrameRequestCallback>();
  let id = 0;
  const globals = {
    window, document, IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (fn: FrameRequestCallback) => { frames.set(++id, fn); return id; },
    cancelAnimationFrame: (frame: number) => frames.delete(frame),
  };
  const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
  const root = createRoot(document.getElementById('root')!);
  const draft = createTextDraft(), first = createTextDraft();
  const input = createRef<HTMLTextAreaElement>();
  let renders = 0;
  const sent: string[] = [];
  const noop = () => {};
  function Conversation() {
    renders++;
    return createElement(Fragment, null,
      createElement(MessageComposer, {
        draft, composerInput: input, online: true, existing: true, hasDestination: true, running: false,
        uploading: false, expanded: false, steeringAvailable: false, directDesktopDeliveryAvailable: false,
        setExpanded: noop, pick: noop, addAttachments: noop, attachmentCount: 0, suggestedDraft: null,
        send: () => sent.push(draft.get()), children: null,
      }),
      createElement(CreateSessionButton, { draft: first, disabled: false, hasAttachments: false, onClick: noop }),
    );
  }
  try {
    await act(async () => root.render(createElement(Conversation)));
    const send = document.querySelector<HTMLButtonElement>('.send-button')!;
    const create = document.querySelector<HTMLButtonElement>('.primary-action')!;
    assert.ok(send.disabled && create.disabled);
    for (const text of ['  ', 'ni', '你', '你好', '你好\n' + '长文'.repeat(100)]) {
      await act(async () => { draft.set(text); });
      assert.equal(input.current?.value, text);
      assert.equal(send.disabled, !text.trim());
    }
    assert.equal(frames.size, 1, 'fallback sizing coalesces edits before paint');
    assert.ok(document.querySelector('.expand-composer'));
    await act(async () => { first.set('another'); });
    assert.equal(create.disabled, false);
    await act(async () => { send.click(); });
    assert.deepEqual(sent, [draft.get()]);
    await act(async () => { draft.set(''); });
    assert.equal(send.disabled, true);
    assert.equal(first.get(), 'another');
    assert.equal(renders, 1);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
  assert.equal(frames.size, 0);
});
