import assert from 'node:assert/strict';
import test from 'node:test';
import { settleDrawer, swipeIntent } from '../web/src/drawer-swipe';

test('drawer ignores jitter, diagonal scrolling and reversed swipes', () => {
  assert.equal(swipeIntent(6, 4, false), 'wait');
  assert.equal(swipeIntent(14, 12, false), 'cancel');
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
    assert.equal(settleDrawer(open, 120 * sign, 320, 0), !open);
    assert.equal(settleDrawer(open, 120 * sign, 320, -.6 * sign), open);
  }
});
