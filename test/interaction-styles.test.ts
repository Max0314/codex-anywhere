import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { compile } from 'sass';
import { isHoverPointer } from '../web/src/pointer-interaction.js';

const css = compile('web/src/styles.scss').css.replace(/var\(--c-[a-f0-9]+,\s*(#[a-f0-9]+)\)/g, '$1');

test('every control inherits transparent tap feedback with keyboard focus preserved', () => {
  assert.match(css, /:root\s*\{\s*-webkit-tap-highlight-color: transparent;/);
  assert.equal((css.match(/-webkit-tap-highlight-color:/g) || []).length, 1);
  assert.match(css, /button\s*\{\s*appearance: none;\s*-webkit-appearance: none;/);
  assert.match(css, /:where\(button, a\[href\], summary, \[role=button\], \[role=option\]\)\s*\{\s*touch-action: manipulation;/);
  assert.match(css, /:focus:not\(:focus-visible\)\s*\{\s*outline: none;/);
  assert.match(css, /:where\([^}]+\):focus-visible\s*\{\s*outline: 2px solid #[\da-f]+;/);
  // The photo canvas handles pinch and swipe itself. Page and control gestures stay native.
  assert.doesNotMatch(css.replace(/\.image-viewer-canvas\s*\{[^}]*\}/, ''), /touch-action: none/);
});

test('all hover decoration is limited to devices with a fine hover pointer', () => {
  const guardedHover = /@media \(hover: hover\) and \(pointer: fine\) \{[\s\S]*?\n\}/g;
  const blocks = [...css.matchAll(guardedHover)].map((match) => match[0]);
  assert.doesNotMatch(css.replace(guardedHover, ''), /:hover/);
  assert.ok(blocks.some((block) => block.includes('.model-fast-button:hover:not(:disabled):not(.active)')));
  assert.ok(blocks.some((block) => block.includes('.permission-mode-options > button:hover:not(:disabled):not(.selected)')));
});

test('fast mode and permission selections remain visible independently of hover', () => {
  assert.match(css, /\.model-fast-button\.active\s*\{[^}]*\scolor:\s*(?!\s*(?:transparent|inherit);)[^;]+;/);
  assert.match(css, /\.permission-mode-options > button\.selected\s*\{[^}]*\sbackground:\s*(?!\s*(?:transparent|none);)[^;]+;/);
  assert.match(css, /\.environment-picker-select \.custom-select-trigger:focus-visible\s*\{[^}]*outline: 2px solid/);
});

test('message metadata keeps its own row and file changes retain keyboard focus', () => {
  assert.match(css, /\.message-meta\s*\{[^}]*flex: 0 0 [\d.]+(?:px|rem);/);
  assert.doesNotMatch(css, /\.message-meta\s*\{[^}]*position:\s*absolute;/);
  assert.match(css, /\.message-change-summary\.interactive\s*\{[^}]*background: transparent;/);
  assert.match(css, /\.message-change-summary\.interactive:focus-visible\s*\{[^}]*background: transparent;/);
  assert.match(css, /\.message-change-summary\.interactive:focus-visible\s*\{[^}]*outline: 2px solid/);
  assert.match(css, /\.icon-button:focus-visible\s*\{[^}]*outline: 2px solid/);
});

test('range sliders do not inherit text-field focus halos but retain keyboard focus', () => {
  assert.match(css, /input:not\(\[type=range\]\):focus, textarea:focus/);
  assert.doesNotMatch(css, /(?:^|\n)input:focus, textarea:focus/);
  assert.match(css, /input:focus-visible::-webkit-slider-thumb/);
  assert.match(css, /input:focus-visible::-moz-range-thumb/);
});

test('touch scrolling and pointer drags do not change the hovered menu option', async () => {
  assert.equal(isHoverPointer({ pointerType: 'touch', buttons: 0 }), false);
  assert.equal(isHoverPointer({ pointerType: 'touch', buttons: 1 }), false);
  assert.equal(isHoverPointer({ pointerType: 'mouse', buttons: 1 }), false);
  assert.equal(isHoverPointer({ pointerType: 'pen', buttons: 1 }), false);
  assert.equal(isHoverPointer({ pointerType: 'mouse', buttons: 0 }), true);
  assert.equal(isHoverPointer({ pointerType: 'pen', buttons: 0 }), true);
  const source = await readFile('web/src/ui-components.tsx', 'utf8');
  assert.match(source, /onPointerMove=\{\(event\) => \{ if \(isHoverPointer\(event\)\)/);
  assert.match(source, /event.key === 'ArrowDown'/);
});

test('mobile lists reserve horizontal gestures and keep theme changes visible under the drawer', async () => {
  assert.match(css, /\.message-list,\s*\.session-list,[^{]+\{[^}]*touch-action: pan-y pinch-zoom/);
  const owner = await readFile('web/src/owner-theme.css', 'utf8');
  assert.match(owner, /\.owner-theme-inset\s*\{[^}]*background:\s*var\(--ui-bg\)/);
  assert.doesNotMatch(owner, /\.drawer-backdrop\s*\{[^}]*backdrop-filter/);
});

test('the engine menu uses non-stretching rows and scrolls instead of shrinking the choices', async () => {
  const menu = await readFile('web/src/engine-workspace.css', 'utf8');
  assert.match(menu, /dialog\.engine-picker-options\s*\{[^}]*overflow:\s*auto/);
  assert.match(menu, /\.engine-picker-items\s*\{[^}]*flex-direction:\s*column/);
  assert.match(menu, /\.engine-picker-options button\s*\{[^}]*flex:\s*none;[^}]*min-height:\s*50px/);
});
