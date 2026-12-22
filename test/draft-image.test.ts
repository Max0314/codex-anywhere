import assert from 'node:assert/strict';
import test from 'node:test';
import type { DraftAttachment } from '../web/src/attachment-draft.js';
import { draftGallery, isDraftImage, type DraftImageAccess } from '../web/src/draft-image.js';
import { isUploadImage } from '../web/src/image-utils.js';

const remote = (id: string, name: string): DraftAttachment =>
  ({ id, reference: true, file: { name, path: '/work/' + name } });

function accessLog() {
  const calls: string[] = [];
  const access: DraftImageAccess = {
    async readPreviewImage(path) { calls.push(path); return 'blob:preview'; },
    async readViewerFile(path, signal, limit) {
      assert.equal(limit, 24 * 1024 * 1024);
      calls.push(path);
      return new File(['GIF89a'], 'image', { type: 'application/octet-stream' });
    },
    async readImageOriginal(path) { calls.push(path); return undefined; },
  };
  return { calls, access };
}

test('draft previews preserve attachment order and identity without changing the upload type', async () => {
  const local = new File(['GIF89a'], 'motion.gif', { type: 'image/gif' });
  const { access, calls } = accessLog();
  const gallery = draftGallery([
    { id: 'a', file: local }, remote('doc', 'notes.txt'), remote('b', 'motion.gif'),
    remote('c', 'image.jpg'), remote('d', 'photo.png'),
  ], new Map([['a', 'blob:local']]), { '/work/photo.png': 'blob:cached' }, access);
  assert.deepEqual(gallery.map(image => image.key), ['a', 'b', 'c', 'd']);
  assert.equal(gallery[0].preview, 'blob:local');
  assert.equal(gallery[3].preview, 'blob:cached');
  assert.equal(isUploadImage(local), false);
  const signal = new AbortController().signal;
  assert.equal(await gallery[0].readPreview!(signal), local);
  assert.deepEqual(calls, []);
  assert.equal(await gallery[2].readPreview!(signal), 'blob:preview');
  assert.deepEqual(calls, ['/work/image.jpg']);
  const gif = await gallery[1].readPreview!(signal);
  assert.ok(gif instanceof Blob);
  assert.equal(gif.type, 'image/gif');
  assert.equal(await gif.text(), 'GIF89a');
  assert.deepEqual(calls, ['/work/image.jpg', '/work/motion.gif']);
});

test('only recognized images open and a cancelled reference cannot produce a stale preview', async () => {
  assert.ok(isDraftImage({ id: 'a', file: new File([], 'photo.PNG') }));
  assert.ok(!isDraftImage({ id: 'b', file: new File([], 'photo.png', { type: 'text/html' }) }));
  assert.ok(!isDraftImage(remote('c', 'photo.gif.html')));
  assert.ok(!isDraftImage(remote('d', 'photo.svg')));
  const [image] = draftGallery([remote('gif', 'image.GIF')], new Map(), undefined, accessLog().access);
  const controller = new AbortController();
  const pending = image.readPreview!(controller.signal);
  controller.abort();
  await assert.rejects(pending, /image_preview_unavailable/);
});
