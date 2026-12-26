import assert from 'node:assert/strict';
import test from 'node:test';
import { ConversationScroll } from '../web/src/conversation-scroll.js';
import { mergeHistorySnapshot, prependHistoryPage, type TimelineItem } from '../web/src/history-utils.js';

function viewport(elastic = false) {
  let top = 0;
  const rows = [{ id: 'a', y: 0, height: 300 }, { id: 'b', y: 300, height: 300 }, { id: 'c', y: 600, height: 400 }];
  const root = {
    clientHeight: 500, scrollHeight: 1000,
    get scrollTop() { return top; },
    set scrollTop(value: number) { top = Math.max(elastic ? -100 : 0, Math.min(value, this.scrollHeight - this.clientHeight)); },
    getBoundingClientRect: () => ({ top: 100 }),
    querySelectorAll: () => rows.map((row) => ({
      dataset: { timelineId: row.id },
      getBoundingClientRect: () => ({ top: row.y - top + 100, bottom: row.y + row.height - top + 100 }),
    })),
  } as unknown as HTMLElement;
  return { root, rows, controller: new ConversationScroll() };
}

test('reading even 80px above the bottom survives live updates; reaching bottom resumes following', () => {
  const { root, controller } = viewport();
  controller.restore(root);
  root.scrollTop -= 80;
  assert.equal(controller.onScroll(root), true);
  root.scrollHeight += 120;
  controller.restore(root);
  assert.equal(root.scrollTop, 420);
  assert.equal(controller.following, false);
  root.scrollTop = root.scrollHeight;
  controller.onScroll(root);
  root.scrollHeight += 90;
  controller.restore(root);
  assert.equal(root.scrollTop, root.scrollHeight - root.clientHeight);
  assert.equal(controller.onScroll(root), false, 'own correction is not user input');
});

test('a continuous swipe reuses the timeline index until content changes', () => {
  const {root,controller,rows}=viewport();
  const query = root.querySelectorAll.bind(root);
  let scans = 0;
  root.querySelectorAll = ((s: string) => { scans++; return query(s); }) as HTMLElement['querySelectorAll'];
  controller.restore(root);
  controller.pause(root);
  for (let i = 0; i < 80; i++) {
    root.scrollTop -= 3;
    controller.onScroll(root);
  }
  assert.equal(scans, 1);
  rows.forEach(row => { row.y += 310; });
  root.scrollHeight += 310;
  controller.restore(root);
  assert.equal(scans, 2);
  assert.equal(root.scrollTop, 570);
});

test('mobile layout changes stay at the latest edge, and jumping there cancels an older-page anchor', () => {
  const {root,controller,rows}=viewport();
  controller.restore(root);
  root.clientHeight=400;
  root.scrollTop=0;
  assert.equal(controller.onScroll(root),false);
  assert.equal(root.scrollTop,600);
  controller.pause(root);
  root.scrollTop=50;
  assert.ok(controller.onScroll(root));
  controller.latest(root);
  rows.forEach(row=>{row.y+=500});
  root.scrollHeight+=500;
  controller.restore(root);
  assert.equal(root.scrollTop,1100);
  assert.equal(controller.following,true);
});

test('prepend preserves the visible message rather than compensating for unrelated growth below it', () => {
  const { root, rows, controller } = viewport();
  root.scrollTop = 320;
  controller.pause(root);
  // A poll arrives while the older-history request is still pending.
  root.scrollHeight += 200;
  controller.restore(root);
  assert.equal(root.scrollTop, 320);
  rows.forEach((row) => { row.y += 450; });
  root.scrollHeight += 450;
  controller.restore(root);
  assert.equal(root.scrollTop, 770);
  // A lazy image above the anchor finishes decoding later.
  rows.forEach((row) => { row.y += 170; });
  root.scrollHeight += 170;
  controller.restore(root);
  assert.equal(root.scrollTop, 940);
});

test('user scrolling during a pending page replaces the old anchor; a removed anchor uses the next row', () => {
  const { root, rows, controller } = viewport();
  root.scrollTop = 320;
  controller.pause(root);
  root.scrollTop = 200;
  controller.onScroll(root);
  rows.forEach((row) => { row.y += 400; });
  root.scrollHeight += 400;
  rows.shift();
  controller.restore(root);
  assert.equal(root.scrollTop, 600);
});

test('upward input cancels a pending bottom correction and session reset discards anchors', () => {
  const { root, controller } = viewport();
  controller.restore(root);
  controller.forceBottom = true;
  controller.pause(root);
  root.scrollTop -= 20;
  controller.onScroll(root);
  controller.restore(root);
  assert.equal(root.scrollTop, 480);
  controller.reset();
  controller.restore(root);
  assert.equal(root.scrollTop, 500);
});

test('a commit before the scroll event keeps compositor movement and only adds the layout delta', () => {
  const { root, controller, rows } = viewport();
  root.scrollTop = 400;
  controller.pause(root);
  root.scrollTop -= 70;
  rows.forEach(row => { row.y += 180; });
  root.scrollHeight += 180;
  controller.restore(root);
  controller.resize(root);
  assert.equal(root.scrollTop, 510);
  root.scrollHeight += 50;
  controller.restore(root);
  assert.equal(root.scrollTop, 510);
  assert.equal(controller.onScroll(root), true, 'the original swipe still reaches history pagination');
  assert.equal(controller.onScroll(root), false);
  root.scrollTop -= 20;
  controller.restore(root);
  assert.equal(root.scrollTop, 490, 'momentum between commits is preserved');
});

test('a live update before the first scroll event preserves the swipe and its direction', () => {
  const { root, controller } = viewport();
  controller.restore(root);
  root.scrollTop -= 95;
  root.scrollHeight += 140;
  controller.restore(root);
  assert.equal(root.scrollTop, 405);
  assert.equal(controller.onScroll(root), true);
  assert.equal(controller.towardHistory, true);
  assert.equal(controller.onScroll(root), false);
  root.scrollTop += 24;
  assert.equal(controller.onScroll(root), true);
  assert.equal(controller.towardHistory, false);
  assert.equal(controller.following, false);
});

test('an elastic overscroll at the top does not become a permanent page offset', () => {
  const { root, controller, rows } = viewport(true);
  controller.pause(root);
  root.scrollTop = -75;
  controller.onScroll(root);
  rows.forEach(row => { row.y += 450; });
  root.scrollHeight += 450;
  controller.restore(root);
  assert.equal(root.scrollTop, 450);
});

test('passive wheel input after native movement still exposes navigation exactly once', () => {
  const { root, controller } = viewport();
  controller.restore(root);
  root.scrollTop -= 110;
  controller.pause(root, true);
  assert.equal(controller.onScroll(root), true);
  assert.equal(controller.following, false);
  assert.equal(controller.onScroll(root), false);
  controller.latest(root);
  assert.equal(controller.onScroll(root), false);
  controller.pause(root, true);
  root.scrollHeight += 40;
  controller.restore(root);
  assert.equal(root.scrollTop, 540, 'a gesture consumed by a child must not permanently stop following');
});

test('a transient shorter snapshot cannot replace the reading anchor or resume following', () => {
  const { root, controller } = viewport();
  root.scrollTop = 420;
  controller.pause(root);
  root.scrollHeight = 800;
  root.scrollTop = 300;
  assert.equal(controller.onScroll(root), false);
  assert.equal(controller.following, false);
  controller.restore(root);
  root.scrollHeight = 1000;
  controller.restore(root);
  assert.equal(root.scrollTop, 420);
  root.scrollHeight = 800;
  root.scrollTop = 300;
  controller.restore(root);
  root.scrollTop = 240;
  controller.onScroll(root);
  root.scrollHeight = 1000;
  controller.restore(root);
  assert.equal(root.scrollTop, 240, 'new input overrides the preserved position');
});

test('a nested paragraph beats its list container even when total height is unchanged', () => {
  const { root, controller } = viewport();
  let y = 350, reads = 0, scans = 0;
  const part = (tagName: string, start: () => number, end: number) => ({
    tagName, isConnected: true, textContent: tagName,
    getBoundingClientRect() { reads++; return { top: 100 + start() - root.scrollTop, bottom: 100 + end - root.scrollTop }; },
  });
  const parts = [part('LI', () => 0, 1000), part('P', () => 0, 350), part('P', () => y, 680)];
  const row = {
    dataset: { timelineId: 'list' }, isConnected: true, contains: () => true,
    getBoundingClientRect: () => ({ top: 100 - root.scrollTop, bottom: 1100 - root.scrollTop }),
    querySelectorAll: () => { scans++; return parts; },
  };
  root.contains = () => true;
  root.querySelectorAll = (() => [row]) as unknown as HTMLElement['querySelectorAll'];
  root.scrollTop = 390;
  controller.pause(root);
  y += 96;
  controller.restore(root);
  assert.equal(root.scrollTop, 486);
  reads = 0;
  for (let i = 0; i < 10; i++) {
    root.scrollHeight += 30;
    controller.restore(root);
    controller.resize(root);
  }
  assert.equal(root.scrollTop, 486);
  assert.equal(scans, 1, 'retained passage needs no markup scan on tail updates');
  assert.equal(reads, 10, 'observer does not repeat the commit measurement');
});

test('persisted image DOM identities survive moving rollout offsets and overlapping pagination', () => {
  const old: TimelineItem = { id: 'page:1', historyTurnId: 'rollout:1', kind: 'assistant', text: '',
    attachment: { name: 'image.png', path: 'C:/image.png' }, completedAt: 1_800_000_000_000 };
  const live = { ...old, id: 'tail:5', historyTurnId: 'tail:thread' };
  const merged = mergeHistorySnapshot([old], [live], new Set(['tail:thread']));
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, old.id);
  const earlier = { ...old, id: 'previous', completedAt: 1_799_999_000_000 };
  const prepended = prependHistoryPage([earlier, old], merged);
  assert.deepEqual(prepended.map((item) => item.id), ['previous', 'page:1']);
});

test('hidden-page layout and scroll events cannot overwrite the reading anchor on wake', () => {
  const { root, rows, controller } = viewport();
  root.scrollTop = 320;
  controller.pause(root);
  controller.suspend(root);
  root.clientHeight = 0;
  root.scrollTop = 0;
  rows.forEach((row) => { row.y += 170; });
  root.scrollHeight += 170;
  assert.equal(controller.onScroll(root), false);
  controller.restore(root);
  root.clientHeight = 500;
  controller.resume(root);
  assert.equal(root.scrollTop, 490);
  assert.equal(controller.following, false);
});

test('an image growing inside the same long reply preserves the currently read paragraph', () => {
  const { root, controller } = viewport();
  const paragraphs = [{ y: 0, height: 120, text: 'before image' }, { y: 300, height: 400, text: 'reading after image' }];
  root.querySelectorAll = (() => [{
    dataset: { timelineId: 'long-reply' },
    getBoundingClientRect: () => ({ top: 100 - root.scrollTop, bottom: 1100 - root.scrollTop }),
    querySelectorAll: () => paragraphs.map((part) => ({
      tagName: 'P', textContent: part.text,
      getBoundingClientRect: () => ({ top: part.y + 100 - root.scrollTop, bottom: part.y + part.height + 100 - root.scrollTop }),
    })),
  }]) as unknown as HTMLElement['querySelectorAll'];
  root.scrollTop = 350;
  controller.pause(root);
  paragraphs[1].y += 200;
  root.scrollHeight += 200;
  controller.restore(root);
  assert.equal(root.scrollTop, 550);
  // An older process page adds paragraphs inside the same retained card.
  paragraphs.forEach((part) => { part.y += 150; });
  paragraphs.unshift({ y: 0, height: 150, text: 'earlier process message' });
  root.scrollHeight += 150;
  controller.restore(root);
  assert.equal(root.scrollTop, 700, 'anchor is found by text after its paragraph index changes');
});
