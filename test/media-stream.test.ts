import assert from 'node:assert/strict';
import test from 'node:test';
import type { BridgeRequest } from '../web/src/bridge-request-manager.js';
import { mediaReader, mediaLimit, playbackRoutes } from '../web/src/media-stream.js';
import { createFile } from 'mp4box';
import { fragmentPoints, mp4Index, rangeReader, seekSample } from '../web/src/mp4-stream.js';

const block = 384 * 1024;
test('MP4 tries the in-page stream first on Mi Browser, other players retain range playback', () => {
  const mi = 'Mozilla/5.0 (Linux; Android) Mobile Safari/537.36 XiaoMi/MiuiBrowser/18.2.0';
  assert.deepEqual(playbackRoutes('video/mp4', mi, true), ['segments', 'ranges']);
  assert.deepEqual(playbackRoutes('video/mp4', mi, false), ['ranges']);
  assert.deepEqual(playbackRoutes('video/webm', mi, true), ['ranges']);
  assert.deepEqual(playbackRoutes('audio/mpeg', mi, true), ['ranges']);
  assert.deepEqual(playbackRoutes('video/mp4', 'Android Chrome/148.0', true), ['ranges', 'segments']);
  assert.deepEqual(playbackRoutes('video/mp4', 'iPhone Safari', true), ['ranges', 'segments']);
});

test('fragmented MP4 accepts an init segment with empty sample tables and unknown duration', async () => {
  const file = createFile();
  file.init();
  file.addTrack({type:'avc1',width:640,height:360});
  const init = new Uint8Array(file.getBuffer().buffer);
  const range = rangeReader(async n => init.subarray(n), init.length, new AbortController().signal);
  const index = await mp4Index(range, init.length);
  assert.equal(index.fragmented, true);
  assert.deepEqual(index.codecs, ['avc1']);
});

test('fragment seeks use only the trailing index and skip missing or inconsistent tables', async () => {
  const tail = Buffer.alloc(8 + 24 + 2 * 19 + 16);
  tail.writeUInt32BE(tail.length);
  tail.write('mfra', 4);
  tail.writeUInt32BE(24 + 2 * 19, 8);
  tail.write('tfra', 12);
  tail[16] = 1;
  tail.writeUInt32BE(7, 20);
  tail.writeUInt32BE(2, 28);
  tail.writeBigUInt64BE(1300n, 40);
  tail.writeBigUInt64BE(48000n, 51);
  tail.writeBigUInt64BE(4500000000n, 59);
  tail.writeUInt32BE(16, tail.length - 16);
  tail.write('mfro', tail.length - 12);
  tail.writeUInt32BE(tail.length, tail.length - 4);
  const size = 5_000_000_000;
  const video = { id: 7, timescale: 1000 };
  const read = (id = video.id) => fragmentPoints(rangeReader(async offset => {
    assert.ok(offset >= size - tail.length);
    return tail.subarray(offset - size + tail.length);
  }, size, new AbortController().signal), size, { ...video, id });
  assert.deepEqual(await read(), [{ time: 0, offset: 1300 }, { time: 48, offset: 4_500_000_000 }]);
  assert.deepEqual(await read(8), []);
  tail.writeUInt32BE(0xffffffff, 28);
  assert.deepEqual(await read(), []);
  tail.fill(0);
  assert.deepEqual(await read(), []);
});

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

test('saving reuses aligned blocks and in-flight playback even when a worker detaches its copy', async () => {
  const { read, calls, controller } = reader(true);
  const bytes = await read(12);
  structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
  const save = read.begin();
  assert.equal(save.available(), block);
  const [first, middle, playing] = await Promise.all([save.chunk(0), save.chunk(block), read(block + 5)]);
  assert.equal(save.available(), 2 * block);
  assert.equal(playing[0], 1);
  assert.equal(first.size, block);
  assert.equal(middle.size, block);
  assert.deepEqual(calls, [0, block]);
  save.finish();
  assert.equal((await read(8 * block))[0], 8);
  const again = read.begin();
  controller.abort();
  assert.equal(again.playing(), false);
  assert.equal((await again.chunk(10 * block)).size, 13);
  assert.equal(read.drained(), undefined);
  again.finish();
  assert.ok(read.drained());
  assert.throws(() => read.begin());
});

test('playback can seek through the complete local file and releases the connector once', async () => {
  const controller = new AbortController();
  let released = 0;
  const read = mediaReader(lease, (async () => assert.fail('unexpected network read')) as BridgeRequest,
    controller.signal, undefined, undefined, async () => { released++; });
  const save = read.begin();
  save.finish(new Blob([new Uint8Array(lease.size).fill(12)]));
  assert.equal((await read(lease.size - 1))[0], 12);
  controller.abort();
  await read.drained();
  save.finish();
  assert.equal(released, 1);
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

test('a legacy connector receives at most one simultaneous request while saving and seeking', async () => {
  const controller = new AbortController();
  let busy = false;
  const read = mediaReader(lease, (async (_action, { offset }) => {
    assert.equal(busy, false);
    busy = true;
    await new Promise<void>(resolve => setImmediate(resolve));
    busy = false;
    return { offset, nextOffset: Number(offset) + block, done: false, data: new Uint8Array(block) };
  }) as BridgeRequest, controller.signal);
  const save = read.begin();
  await Promise.all([save.chunk(0), read(4 * block), save.chunk(block)]);
  save.finish();
  controller.abort();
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
