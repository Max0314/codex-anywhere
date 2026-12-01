import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { saveImageAttachment } from '../src/connector/attachments.js';
import { FileUploadManager } from '../src/connector/file-uploads.js';
import { parseUserMessage } from '../src/shared/message-content.js';
import { appendAttachments, type DraftAttachment } from '../web/src/attachment-draft.js';
import type { BridgeRequest } from '../web/src/bridge-request-manager.js';
import { uploadAttachments, buildAttachmentMessage, type SentAttachment } from '../web/src/file-upload.js';
import { localFilePathFromHref } from '../web/src/file-utils.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGZkAAAAASUVORK5CYII=', 'base64');
function choice(id: number, image = false): DraftAttachment {
  return { id: String(id), file: image ? new File([png], id + '.png', { type: 'image/png' })
    : new File(['content ' + id], id + ' [notes].txt') };
}

test('append keeps selection order and existing items, limits overflow, and permits refilling a removed slot', () => {
  const first = appendAttachments([], [choice(1), choice(2)]);
  const full = appendAttachments(first.items, [choice(3), choice(4), choice(5), choice(6)]);
  assert.deepEqual(full.items.map(x => x.id), ['1','2','3','4','5']);
  assert.match(full.error, /5/);
  const refilled = appendAttachments(full.items.filter(x => x.id !== '2'), [choice(7)]);
  assert.deepEqual(refilled.items.map(x => x.id), ['1','3','4','5','7']);
  assert.equal(refilled.error, '');
});

test('mixed uploads keep confirmed files on retry and persist all five links in one history message', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'codex-five-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const uploads = new FileUploadManager({ directory });
  const items = [choice(1,true), choice(2), choice(3,true), choice(4), choice(5)];
  const cache = new WeakMap<DraftAttachment, SentAttachment>();
  const starts: string[] = [];
  let statusReads = 0;
  let interrupt = true;
  const request: BridgeRequest = async <T>(action: string, payload: Record<string, unknown>) => {
    if (action === 'connector.status') {
      statusReads++;
      return { capabilities: { fileUpload: true } } as T;
    }
    if (action === 'attachment.upload') {
      starts.push(String(payload.name));
      return await saveImageAttachment(payload, { directory }) as T;
    }
    if (action === 'file.upload.begin') {
      starts.push(String(payload.name));
      if (interrupt && payload.name === items[3].file.name) throw Error('offline');
    }
    const method = action.split('.').at(-1) as 'begin' | 'chunk' | 'complete' | 'cancel';
    return await uploads[method](payload, 'test-device') as T;
  };
  const send = () => uploadAttachments(items, cache, request, () => {}, () => true);
  await assert.rejects(send(), /offline/);
  interrupt = false;
  const sent = await send();
  assert.deepEqual(starts, [0,1,2,3,3,4].map(i => items[i].file.name));
  assert.equal(statusReads, 2); // Once per attempt, including the retry.
  for (const [i, entry] of sent.entries()) {
    assert.deepEqual(await readFile(entry.item.path), Buffer.from(await items[i].file.arrayBuffer()));
  }
  const message = buildAttachmentMessage('compare all', sent, true);
  assert.equal(message.image, undefined);
  assert.equal(parseUserMessage(message.turnText).text, message.visibleText);
  assert.equal(message.visibleText.split('\n\n').length, 6);
  const paths = Array.from(message.visibleText.matchAll(/\]\(<([^>]+)>\)/g), match => localFilePathFromHref(match[1]));
  assert.deepEqual(paths, sent.map(({ item }) => item.path));
  const single = buildAttachmentMessage('compare one', sent.slice(0,1), true);
  assert.equal(single.image?.path, sent[0].item.path);
  assert.equal(single.visibleText, 'compare one');
  assert.match(buildAttachmentMessage('', sent, false).turnText, /## My request:/);
});
