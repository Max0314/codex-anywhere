import assert from 'node:assert/strict';
import test from 'node:test';
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { parseHTML } from 'linkedom';
import { MessageBubble } from '../web/src/message-bubble.js';
import { ImageViewer } from '../web/src/image-save-dialog.js';
import { MessageMarkdown } from '../web/src/message-markdown.js';
import { isRasterImageFilePath } from '../web/src/file-utils.js';
import { createLinkedImageReader, readLinkedImagePreview } from '../web/src/file-preview-client.js';
import { useTimelineImages } from '../web/src/timeline-images.js';
import { previewFailure } from '../web/src/image-preview-error.js';
import type { BridgeRequest } from '../web/src/bridge-request-manager.js';
import { readImageAttachment } from '../src/connector/attachments.js';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('linked images preview from project, generated and other readable directories without configured roots', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'linked-image-preview-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const local = join(directory, 'project'), generated = join(directory, 'custom-codex-home', 'generated_images');
  await mkdir(local);
  await mkdir(generated, { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const generatedPath = join(generated, 'result.png'), localPath = join(local, 'result.png'), outsidePath = join(directory, 'outside.png');
  for (const path of [generatedPath, localPath, outsidePath]) await writeFile(path, png);
  const sources: unknown[] = [];
  const request: BridgeRequest = (async (action, payload) => {
    assert.equal(action, 'attachment.read');
    sources.push(payload.source);
    return readImageAttachment(payload, { generatedDirectory: generated });
  }) as BridgeRequest;
  assert.match(await readLinkedImagePreview(request, generatedPath), /^data:image\/webp;base64,/);
  assert.deepEqual(sources.splice(0), ['local']);
  assert.match(await readLinkedImagePreview(request, localPath), /^data:image\/webp;base64,/);
  assert.deepEqual(sources.splice(0), ['local']);
  assert.match(await readLinkedImagePreview(request, outsidePath), /^data:image\/webp;base64,/);
  assert.deepEqual(sources.splice(0), ['local']);
});

test('linked-image fallback neither retries network errors nor accepts unsupported preview types', async () => {
  for (const message of ['request_timeout', 'local_image_not_found', 'local_image_content_mismatch', 'download_cancelled']) {
    let calls = 0;
    const request: BridgeRequest = async () => { calls++; throw new Error(message); };
    await assert.rejects(readLinkedImagePreview(request, '/root/image.png'), { message });
    assert.equal(calls, 1);
  }
  let calls = 0;
  const request: BridgeRequest = (async () => {
    if (++calls === 1) throw new Error('local_image_path_not_allowed');
    return { mimeType: 'image/svg+xml', data: 'bm90LWFuLWltYWdl' };
  }) as BridgeRequest;
  await assert.rejects(readLinkedImagePreview(request, 'D:\\custom-home\\generated_images\\result.png'), /attachment_content_mismatch/);
  assert.equal(calls, 2);
});

test('raster preview buttons handle ECS, Windows and relative Markdown links without fetching remote images', () => {
  const markup = renderToStaticMarkup(createElement(MessageMarkdown, {
    text: '[ECS](/root/output/a.png) [Windows](D:/output/b.JPG) [relative](../c.webp) '
      + '[external](https://example.com/d.png) [document](/root/a.pdf) ![inline](../e.jpeg)',
    basePath: '/root/output/readme.md', onDownloadFile() {}, onPreviewImage() {},
  }));
  const { document } = parseHTML(markup);
  assert.equal(document.querySelectorAll('[data-preview-image-path][aria-haspopup="dialog"]').length, 4);
  assert.equal(document.querySelectorAll('img').length, 0, 'previews are read only on demand');
  assert.equal(document.querySelector('a[href="https://example.com/d.png"]')?.getAttribute('target'), '_blank');
  assert.equal(isRasterImageFilePath('/a.PNG'), true);
  for (const path of ['/a.png.exe', '/a.svg', '/a.gif', '/a.txt']) assert.equal(isRasterImageFilePath(path), false);
  const fallback = renderToStaticMarkup(createElement(MessageMarkdown, {
    text: '[image](/root/a.png)', onDownloadFile() {},
  }));
  assert.doesNotMatch(fallback, /data-preview-image-path|aria-haspopup/);
});

test('conversation attachments have a single action per label and only standalone groups discard separators', () => {
  const markup = renderToStaticMarkup(createElement(MessageMarkdown, {
    text: '[文件引用](D:/build/a.png) · [图片预览](/b.png) · [横屏视频](/c.png)\n\n'
      + '[动画](/a.gif) [视频](/b.mp4) [音乐](/c.mp3) [文档](/d.pdf)\n\n'
      + '参见 [图](/a.png) · [官网](https://example.com) 和 [代码](/a.ts)',
    onPreviewImage() {}, onDownloadFile() {},
  }));
  const { document } = parseHTML(markup);
  const groups = document.querySelectorAll('.message-attachment-group');
  assert.equal(groups.length, 2);
  assert.equal(groups[0].textContent, '文件引用图片预览横屏视频');
  assert.equal(groups[0].querySelectorAll('a[data-preview-image-path]').length, 3);
  assert.equal(groups[0].querySelectorAll('button, img').length, 0);
  assert.equal(groups[1].querySelectorAll('.message-attachment .media-icon').length, 4);
  assert.equal(groups[1].querySelectorAll('[data-preview-image-path]').length, 0);
  assert.equal(document.querySelector('p:not(.message-attachment-group)')?.textContent, '参见 图 · 官网 和 代码');
  assert.equal(document.querySelector('a[href="/a.ts"]')?.className, '');
});

test('retrying a conversation image leaves its siblings in flight and exposes only safe error labels', async () => {
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const {window, document} = parseHTML('<html><body><div id="root"></div></body></html>');
  for (const [key, value] of [['window', window], ['document', document], ['IS_REACT_ACT_ENVIRONMENT', true]] as const) {
    Object.defineProperty(globalThis, key, {configurable: true, value});
  }
  const root = createRoot(document.getElementById('root')!);
  const calls: string[] = [];
  let finish!: () => void;
  const wait = new Promise<void>(resolve => { finish = resolve; });
  const request = (async (_action, payload, options) => {
    calls.push(payload.path);
    if (payload.path === 'slow') await wait;
    if (payload.path === 'missing' && calls.length === 2) throw Error('generated_image_not_found');
    assert.ok(!options?.signal?.aborted);
    return {mimeType:'image/webp', data:'YQ=='};
  }) as BridgeRequest;
  const images = ['slow', 'missing'].map(path => ({path,name:path}));
  let epoch = 1;
  function Harness() {
    const {attachmentUrls,imageFailures,retryImage} = useTimelineImages('session',images,true,epoch,request);
    return images.map(attachment => createElement(MessageBubble, {
      key:attachment.path, item:{id:attachment.path,kind:'assistant',text:'',attachment},
      imageSource:attachmentUrls[attachment.path], imageFailure:imageFailures[attachment.path],
      onRetryImage:retryImage, onDownloadFile() {}, onReadVisualization:async () => '',
    }));
  }
  try {
    await act(async () => root.render(createElement(Harness)));
    assert.match(document.body.textContent!, /图片不存在或无法读取/);
    assert.match(previewFailure(Error('request_timeout')), /超时/);
    assert.doesNotMatch(previewFailure(Error('EACCES: private.png')), /private/);
    await act(async () => { document.querySelector('.message-image-state button')!.dispatchEvent(new window.Event('click',{bubbles:true})); });
    assert.deepEqual(calls,['slow','missing','missing']);
    assert.equal(document.querySelectorAll('.message-image img').length, 1);
    await act(async () => finish());
    assert.equal(document.querySelectorAll('.message-image img').length, 2);
    epoch++;
    await act(async () => root.render(createElement(Harness)));
    assert.deepEqual(calls, ['slow','missing','missing']);
  } finally {
    finish();
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else Reflect.deleteProperty(globalThis,key);
    }
  }
});

test('one gallery shares an active read with the strip without sharing cancellation or another computer’s cache', async () => {
  const reads: { signal: AbortSignal; finish: () => void }[] = [];
  const request = ((_action, _payload, options) => new Promise(resolve => reads.push({
    signal: options!.signal!, finish: () => resolve({ mimeType: 'image/png', data: 'aA==' }),
  }))) as BridgeRequest;
  const read = createLinkedImageReader(request);
  const path = '/root/photo.png';
  const viewer = new AbortController(), strip = new AbortController();
  const main = read(path, viewer.signal);
  const thumb = read(path, strip.signal);
  assert.equal(reads.length, 1);
  strip.abort();
  await assert.rejects(thumb, { name: 'AbortError' });
  assert.equal(reads[0].signal.aborted, false);
  reads[0].finish();
  assert.equal(await main, await read(path));
  assert.equal(reads.length, 1);
  const other = createLinkedImageReader(request);
  const stale = other(path, viewer.signal);
  viewer.abort();
  await assert.rejects(stale, { name: 'AbortError' });
  assert.ok(reads[1].signal.aborted);
  const fresh = other(path);
  reads[1].finish();
  reads[2].finish();
  assert.match(await fresh, /^data:image\/png/);
  assert.equal(reads.length, 3);
});

for (const kind of ['assistant', 'progress', 'reply', 'instructions'] as const) test(`${kind} image links preview on demand, preserve original downloads, retry failures, and ignore closed/stale reads`, async () => {
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  for (const [key, value] of [['window', window], ['document', document], ['IS_REACT_ACT_ENVIRONMENT', true]] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const root = createRoot(document.getElementById('root')!);
  const pending: { path: string; resolve: (url: string) => void; reject: (error: Error) => void }[] = [];
  const downloads: string[] = [];
  const click = async (selector: string) => act(async () => {
    const element = document.querySelector(selector);
    assert.ok(element, selector);
    element.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
  });
  try {
    const text = '预览 [机甲](/root/a.png) 和 [动漫](/root/b.png)，尚未上线。';
    await act(async () => root.render(createElement(MessageBubble, {
      item: kind === 'reply' ? { id: 'images', kind: 'user', text,
        questionReplies: [{ questionItemId: 'q', question: 'Which?', answer: text }] }
        : kind === 'instructions' ? { id: 'images', kind: 'user',
          text: `# AGENTS.md instructions\n\n<INSTRUCTIONS>\n${text}\n</INSTRUCTIONS>` }
        : { id: 'images', kind, text },
      onDownloadFile: path => { downloads.push(path); },
      onReadVisualization: async () => '',
      onReadPreviewImage: path => new Promise<string>((resolve, reject) => pending.push({ path, resolve, reject })),
    })));
    if (kind === 'instructions') await click('.agent-instructions-toggle');
    assert.equal(pending.length, 0);
    await click('a[href="/root/a.png"]');
    assert.deepEqual(downloads, [], 'opening a preview must not request a download');
    assert.equal(pending[0].path, '/root/a.png');
    assert.equal(document.querySelector('[role="dialog"]')?.parentElement, document.body,
      'the preview must escape the scrolling/animated message bubble');
    assert.match(document.querySelector('[role="dialog"]')!.textContent!, /正在读取图片/);
    await act(async () => pending[0].resolve('data:image/webp;base64,YQ=='));
    assert.equal(document.querySelector('.image-viewer-canvas img')?.getAttribute('src'), 'data:image/webp;base64,YQ==');
    assert.match(document.querySelector('.image-viewer-header')!.textContent!, /1 \/ 2/);
    await click('.image-viewer-actions button');
    await click('.image-save-destinations button');
    assert.deepEqual(downloads, ['/root/a.png']);
    await click('[aria-label="关闭图片预览"]');
    await click('a[data-preview-image-path="/root/b.png"] span');
    await act(async () => pending[1].reject(new Error('local_image_not_found')));
    assert.match(document.querySelector('[role="dialog"]')!.textContent!, /图片不存在或无法读取/);
    assert.doesNotMatch(document.querySelector('[role="dialog"]')!.textContent!, /仍可下载/);
    await click('.image-viewer-empty button');
    assert.equal(pending[2].path, '/root/b.png');
    await click('[aria-label="关闭图片预览"]');
    await act(async () => pending[2].resolve('data:image/webp;base64,Yg=='));
    assert.equal(document.querySelector('[role="dialog"]'), null);
    await click('a[data-preview-image-path="/root/a.png"] svg');
    await click('[aria-label="下一张"]');
    await act(async () => pending[3].resolve('data:image/webp;base64,YQ=='));
    assert.equal(document.querySelector('.image-viewer-canvas img'), null);
    await act(async () => pending[4].resolve('data:image/webp;base64,Yg=='));
    assert.equal(document.querySelector('.image-viewer-canvas img')?.getAttribute('alt'), 'b.png');
    await act(async () => {
      document.querySelector('dialog')!.dispatchEvent(new window.Event('cancel', { bubbles: true, cancelable: true }));
    });
    assert.equal(document.querySelector('[role="dialog"]'), null);
    for (const error of ['local_image_path_not_allowed', 'generated_image_path_not_allowed']) {
      await click('a[data-preview-image-path="/root/a.png"]');
      await act(async () => pending.at(-1)!.reject(new Error(error)));
      const failure = document.querySelector('.image-viewer-empty')!;
      assert.match(failure.textContent!, /这台电脑无法访问此图片/);
      assert.doesNotMatch(failure.textContent!, /仍可下载|path_not_allowed/);
      await click('.image-viewer-empty button');
      await act(async () => pending.at(-1)!.resolve('data:image/webp;base64,YQ=='));
      assert.equal(document.querySelector('.image-viewer-empty'), null);
      assert.ok(document.querySelector('.image-viewer-canvas img'));
      await click('[aria-label="关闭图片预览"]');
    }
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('inline generated-image preview button opens without starting an original download', async () => {
  const keys = ['window', 'document', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  for (const [key, value] of [['window', window], ['document', document], ['IS_REACT_ACT_ENVIRONMENT', true]] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const root = createRoot(document.getElementById('root')!);
  const path = '/root/.codex/generated_images/thread/exec-result.png';
  const requests: unknown[] = [];
  let downloads = 0;
  const request: BridgeRequest = (async (_action, payload) => {
    requests.push(payload);
    if (payload.source === 'local') throw new Error('local_image_path_not_allowed');
    return { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=' };
  }) as BridgeRequest;
  try {
    await act(async () => root.render(createElement(MessageBubble, {
      item: { id: 'generated', kind: 'assistant', text: `![修改后的黑金战舰](${path})` },
      onReadVisualization: async () => '',
      onDownloadFile: () => { downloads++; },
      onReadPreviewImage: path => readLinkedImagePreview(request, path),
    })));
    await act(async () => document.querySelector('button[data-preview-image-path]')!.dispatchEvent(
      new window.Event('click', { bubbles: true, cancelable: true }),
    ));
    assert.deepEqual(requests, [{ path, source: 'local' }, { path, source: 'generated' }]);
    assert.equal(downloads, 0);
    assert.match(document.querySelector('.image-viewer-canvas img')!.getAttribute('src')!, /^data:image\/png;base64,/);
    assert.equal(document.querySelector('.image-viewer')?.parentElement, document.body);
  } finally {
    await act(async () => root.unmount());
    assert.equal(document.querySelector('.image-viewer'), null);
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});

test('the viewer keeps progress, cancellation and retry with the image and shares original bytes only on a fresh click', async () => {
  const keys = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'] as const;
  const saved = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  const root = createRoot(document.getElementById('root')!);
  const original = new File(['original'], 'high.png', { type: 'image/png' });
  const preview = 'data:image/png;base64,YQ==';
  const reads: { signal: AbortSignal; resolve: (file: File) => void; reject: (error: Error) => void }[] = [];
  const shares: File[] = [];
  const navigator = {
    canShare: () => true,
    share: async ({ files }: { files: File[] }) => { shares.push(...files); },
  };
  for (const [key, value] of [['window', window], ['document', document], ['navigator', navigator], ['IS_REACT_ACT_ENVIRONMENT', true]] as const) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const click = (label: string) => act(async () => {
    const button = [...document.querySelectorAll('button')].find(element => element.textContent === label);
    assert.ok(button, label);
    button.dispatchEvent(new window.Event('click', { bubbles: true, cancelable: true }));
  });
  try {
    await act(async () => root.render(createElement(ImageViewer, {
      images: [{ key: '/high.png', name: 'high.png', preview, readOriginal: (signal, progress) => {
        progress(15, 30);
        return new Promise<File>((resolve, reject) => reads.push({ signal, resolve, reject }));
      } }],
      onClose() {},
    })));
    assert.equal(reads.length, 0);
    assert.equal(document.querySelector('dialog img')?.getAttribute('src'), preview);
    await click('保存图片');
    assert.match(document.querySelector('.image-viewer-progress')!.textContent!, /50%/);
    assert.deepEqual(shares, []);
    await click('取消');
    assert.equal(reads[0].signal.aborted, true);
    await act(async () => reads[0].resolve(original));
    assert.equal(document.querySelector('dialog img')?.getAttribute('src'), preview);
    await click('查看原图');
    await act(async () => reads[1].reject(new Error('download_file_not_found')));
    assert.match(document.querySelector('.image-viewer-notice')!.textContent!, /被移动或删除/);
    assert.equal(document.querySelector('dialog img')?.getAttribute('src'), preview);
    await click('重试读取');
    await act(async () => reads[2].resolve(original));
    assert.equal(document.querySelector('a[download]')?.getAttribute('download'), 'high.png');
    assert.match(document.querySelector('dialog img')!.getAttribute('src')!, /^blob:/);
    await click('系统分享由系统选择保存位置或应用');
    assert.deepEqual(shares, [original]);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
