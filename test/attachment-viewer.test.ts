import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { parseHTML } from 'linkedom';
import { parseDelimitedTable } from '../web/src/spreadsheet-preview.js';
import { AttachmentAccess, FilePreviewWindow } from '../web/src/file-preview-window.js';

test('delimited preview preserves quoted fields and newlines, respects limits, and declines malformed quoting', () => {
  assert.deepEqual(parseDelimitedTable('\uFEFF编号,\"示例,名称\"\r\n001,\"一行\n\"\"二行\"\"\"\r\n', 'report.csv', ','), {
    name: 'report.csv', truncated: false, cells: [['编号', '示例,名称'], ['001', '一行\n\"二行\"']],
  });
  assert.deepEqual(parseDelimitedTable('A\tB\n1\t', 'report.tsv', '\t')?.cells, [['A', 'B'], ['1', '']]);
  assert.equal(parseDelimitedTable('A,\"unfinished', 'broken.csv', ','), null);
  const wide = parseDelimitedTable(Array.from({ length: 101 }, () => Array(31).fill('cell').join(',')).join('\n'), 'table.csv', ',')!;
  assert.equal(wide.cells.length, 100);
  assert.equal(wide.cells[0].length, 30);
  assert.equal(wide.truncated, true);
});

test('an archive reads metadata without downloading, retains the card on failure, and saves the original after retry', async () => {
  const globals = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = globals.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  for (const [key, value] of [['window', window], ['document', document], ['IS_REACT_ACT_ENVIRONMENT', true]] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const original = new File(['original archive'], 'archive.zip');
  const root = createRoot(document.getElementById('root')!);
  let reads = 0;
  const provider = {
    scope: 'pc:chat', progress: null, cancel() {},
    readDetails: async () => ({ name: original.name, size: original.size }),
    readFile: async () => {
      if (++reads === 1) throw Error('download_file_not_found');
      return original;
    },
  };
  const click = (text: string) => act(async () => {
    const button = [...document.querySelectorAll('button')].find(item => item.textContent === text);
    assert.ok(button, text);
    button.dispatchEvent(new window.Event('click', { bubbles: true }));
  });
  try {
    await act(async () => root.render(createElement(AttachmentAccess.Provider, { value: provider },
      createElement(FilePreviewWindow, {
        kind: 'file', path: '/archive.zip', name: 'archive.zip', fileType: 'ZIP',
        onClose() {}, onDownload() { assert.fail('The dialog owns the current transfer'); },
      }),
    )));
    assert.equal(reads, 0);
    assert.match(document.querySelector('header small')!.textContent!, /ZIP.*16 B/);
    await click('下载原文件');
    assert.match(document.querySelector('.attachment-viewer-status')!.textContent!, /不存在/);
    assert.equal(document.querySelector('.attachment-file-card h2')!.textContent, 'archive.zip');
    await click('重试');
    assert.equal(document.querySelector('a[download]')!.getAttribute('download'), 'archive.zip');
    assert.equal(reads, 2);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
