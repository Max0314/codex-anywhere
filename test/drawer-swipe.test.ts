import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { attachDrawerSwipe, drawerStartAllowed, settleDrawer, swipeIntent } from '../web/src/drawer-swipe';

test('opening starts in the left third, closing also works across the list and mask', () => {
  for (const width of [320, 393, 430, 760]) {
    assert.equal(drawerStartAllowed(15, width, false), false);
    assert.equal(drawerStartAllowed(16, width, false), true);
    assert.equal(drawerStartAllowed(width / 3, width, false), true);
    assert.equal(drawerStartAllowed(width / 3 + 1, width, false), false);
    assert.equal(drawerStartAllowed(width - 8, width, true), true);
  }
});

test('drawer ignores jitter, diagonal scrolling and reversed swipes', () => {
  assert.equal(swipeIntent(6, 4, false), 'wait');
  assert.equal(swipeIntent(8, 7, false), 'drag');
  assert.equal(swipeIntent(14, 12, false), 'drag');
  assert.equal(swipeIntent(8, 9, false), 'wait');
  assert.equal(swipeIntent(21, 16, false), 'drag');
  assert.equal(swipeIntent(-19, 15, true), 'drag');
  assert.equal(swipeIntent(27, 28, false), 'cancel');
  assert.equal(swipeIntent(18, 80, true), 'cancel');
  assert.equal(swipeIntent(25, 3, true), 'cancel');
  assert.equal(swipeIntent(25, 3, false), 'drag');
  assert.equal(swipeIntent(-20, 4, true), 'drag');
});

test('drawer settles in either direction by distance, quick flick or reversal', () => {
  for (const open of [true, false]) {
    const sign = open ? -1 : 1;
    assert.equal(settleDrawer(open, 20 * sign, 320, sign), open);
    assert.equal(settleDrawer(open, 50 * sign, 320, .6 * sign), !open);
    assert.equal(settleDrawer(open, 50 * sign, 320, 0), open);
    assert.equal(settleDrawer(open, 64 * sign, 320, 0), !open);
    assert.equal(settleDrawer(open, 35 * sign, 320, .4 * sign), !open);
    assert.equal(settleDrawer(open, 54 * sign, 268, 0), !open);
    assert.equal(settleDrawer(open, 120 * sign, 320, 0), !open);
    assert.equal(settleDrawer(open, 120 * sign, 320, -.6 * sign), open);
  }
});

test('a curved swipe reserves scrolling only after horizontal lock, and releases it on cancel', t => {
  const { document, window: dom } = parseHTML(
    '<main><aside class="sidebar"></aside><button class="drawer-backdrop"></button>' +
    '<section class="conversation"><p class="message-list"></p></section></main>');
  const shell = document.querySelector('main')!;
  const target = document.querySelector('p')!;
  Object.defineProperty(shell, 'hasPointerCapture', { value: () => false });
  Object.defineProperty(document.querySelector('aside'), 'offsetWidth', { value: 320 });
  const globals = {
    Element: dom.Element,
    window: Object.assign(new EventTarget(), { innerWidth: 393, getSelection: () => null }),
    matchMedia: () => Object.assign(new EventTarget(), { matches: true }),
  };
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else Reflect.deleteProperty(globalThis, name);
    });
  }
  const changes: boolean[] = [];
  const detach = attachDrawerSwipe(shell, open => changes.push(open));
  const send = (type: string, clientX: number, clientY: number) => {
    const e = Object.assign(new dom.Event(type, { bubbles: true, cancelable: true }), {
      pointerType: 'touch', isPrimary: true, pointerId: 1, clientX, clientY, touches: [{ clientX, clientY }],
    });
    target.dispatchEvent(e);
    return e.defaultPrevented;
  };
  send('pointerdown', 38, 100);
  send('pointermove', 48, 103);
  assert.equal(send('touchmove', 53, 130), true);
  send('pointerup', 178, 154);
  assert.deepEqual(changes, [true]);
  send('pointerdown', 38, 100);
  assert.equal(send('touchmove', 46, 107), true);
  send('pointercancel', 46, 107);
  assert.equal(send('touchmove', 65, 129), false);
  send('pointerdown', 38, 100);
  assert.equal(send('touchmove', 42, 116), false);
  assert.equal(send('touchmove', 126, 135), false);
  send('pointerdown', 151, 100);
  assert.equal(send('touchmove', 250, 103), false);
  assert.deepEqual(changes, [true]);
  detach();
});
