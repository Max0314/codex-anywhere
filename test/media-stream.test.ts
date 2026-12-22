import assert from 'node:assert/strict';
import test from 'node:test';
import type { BridgeRequest } from '../web/src/bridge-request-manager.js';
import { mediaReader, mediaLimit } from '../web/src/media-stream.js';
import { mp4Index, rangeReader, seekSample } from '../web/src/mp4-stream.js';

const block = 384 * 1024;
const lease = { name: 'test.mp4', size: 10 * block + 13, downloadId: 'id', downloadToken: 'token' };
function reader(windowed: boolean, buffered?: () => number) {
  const calls: number[] = [];
  const controller = new AbortController();
  const request = (async (action: string, payload: Record<string, unknown>) => {
    assert.equal(action, 'file.download.chunk');
    assert.equal(payload.waitForSlot, true);
    const offset = Number(payload.offset);
    calls.push(offset);
    const nextOffset = Math.min(lease.size, offset + block);
    return {
      offset,
      nextOffset,
      done: nextOffset === lease.size,
      data: Buffer.alloc(nextOffset - offset, Math.floor(offset / block)).toString('base64'),
    };
  }) as BridgeRequest;
  const read = mediaReader(
    windowed ? { ...lease, window: 4, chunkBytes: block } : lease,
    request,
    controller.signal,
    buffered,
  );
  return { read, calls, controller };
}

test('media reads ahead only on sequential negotiated reads and reuses overlapping ranges', async () => {
  const { read, calls, controller } = reader(true);
  assert.equal((await read(1)).length, block - 1);
  await read(55);
  assert.deepEqual(calls, [0]);
  assert.equal((await read(block))[0], 1);
  assert.deepEqual(calls, [0, block, 2 * block, 3 * block, 4 * block]);
  assert.deepEqual(await read(4 * block - 2), new Uint8Array([3, 3]));
  assert.deepEqual(await read(10 * block + 10), new Uint8Array([10, 10, 10]));
  assert.equal(calls.length, 6);
  controller.abort();
  await assert.rejects(read(block));
});

test('playback uses smaller windows with ample buffered media and no speculation on a seek', async () => {
  let seconds = 11;
  const { read, calls } = reader(true, () => seconds);
  await read(0);
  await read(block);
  assert.deepEqual(calls, [0, block]);
  seconds = 6;
  await read(2*block);
  await read(8*block);
  assert.deepEqual(calls, [0, block, 2*block, 3*block, 8*block]);
});

test('a transient network interruption replays the same range request once the channel returns', async () => {
  const ids: (string | undefined)[] = [];
  const read = mediaReader(lease, (async (_action, _payload, options) => {
    ids.push(options?.requestId);
    if (ids.length === 1) throw Error('secure_channel_not_ready');
    return { offset:0, nextOffset:block, done:false, data:new Uint8Array(block) };
  }) as BridgeRequest, new AbortController().signal);
  assert.equal((await read(0)).length,block);
  assert.ok(ids[0]);
  assert.deepEqual(ids,[ids[0],ids[0]]);
});

test('legacy media reads are serial, reuse the previous block and support exact byte ranges', async () => {
  const { read, calls, controller } = reader(false);
  const range = rangeReader(read, lease.size, controller.signal);
  await read(0);
  const b = await range(block - 2, 6);
  assert.deepEqual(b, new Uint8Array([0, 0, 1, 1, 1, 1]));
  assert.deepEqual(calls, [0, block]);
  await assert.rejects(range(lease.size - 1, 2));
  await assert.rejects(range(0, mediaLimit + 1));
  controller.abort();
  await assert.rejects(range(block, 1));
});

test('MP4 index jumps over large mdat and refuses oversized metadata and compact sample counts', async () => {
  const end = 2 ** 31 + 32;
  const offsets: number[] = [];
  const range = rangeReader(
    async (offset) => {
      offsets.push(offset);
      const b = Buffer.alloc(16);
      b.writeUInt32BE(offset === 0 ? end : 13 * 1024 * 1024);
      b.write(offset === 0 ? 'mdat' : 'moov', 4);
      return b;
    },
    end + 14 * 1024 * 1024,
    new AbortController().signal,
  );
  await assert.rejects(mp4Index(range, end + 14 * 1024 * 1024), /mp4_index/);
  assert.deepEqual(offsets, [0, end]);
  const malformed = Buffer.alloc(28);
  malformed.writeUInt32BE(28);
  malformed.write('moov', 4);
  malformed.writeUInt32BE(20, 8);
  malformed.write('stsz', 12);
  malformed.writeUInt32BE(1, 20);
  malformed.writeUInt32BE(0xffffffff, 24);
  const invalid = rangeReader(async () => malformed, 28, new AbortController().signal);
  await assert.rejects(mp4Index(invalid, 28), /mp4_samples/);
});

test('MP4 seek lands at the preceding random access sample', () => {
  const samples = Array.from({ length: 30 }, (_, dts) => ({ dts, is_sync: dts % 7 === 0 })) as Parameters<
    typeof seekSample
  >[0];
  assert.equal(seekSample(samples, 16.8), 14);
  assert.equal(seekSample(samples, 0.9), 0);
  assert.equal(seekSample(samples, 28), 28);
});
