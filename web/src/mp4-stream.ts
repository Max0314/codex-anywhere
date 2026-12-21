import { createFile, DataStream, MP4BoxBuffer, type Sample } from 'mp4box';

type Read = (offset: number) => Promise<Uint8Array>;
const MiB = 1024 * 1024;

// Keep at most one extra block here. Avoid a new RPC or a copy of the rest
// of the block for every audio sample in an interleaved file.
export function rangeReader(read: Read, size: number, signal: AbortSignal) {
  let block: Uint8Array = new Uint8Array();
  let start = -1;
  return async (at: number, count: number) => {
    if (
      !Number.isSafeInteger(at) ||
      !Number.isSafeInteger(count) ||
      at < 0 ||
      count <= 0 ||
      count > 12 * MiB ||
      at + count > size
    )
      throw Error('mp4_range');
    const result = new Uint8Array(count);
    let used = 0;
    while (used < count) {
      signal.throwIfAborted();
      if (at < start || at >= start + block.length) {
        block = await read(at);
        if (!block.length) throw Error('mp4_empty');
        start = at;
      }
      const part = block.subarray(at - start, at - start + count - used);
      result.set(part, used);
      used += part.length;
      at += part.length;
    }
    return result;
  };
}

// Compact sample tables can describe enormous arrays in just a few bytes.
// Reject those counts before the parser expands them, including unused tracks.
function checkIndex(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let samples = 0;
  let boxes = 0;
  function visit(start: number, end: number, depth: number) {
    if (depth > 6) throw Error('mp4_index');
    for (let at = start; at < end; ) {
      if (++boxes > 8192 || at + 8 > end) throw Error('mp4_index');
      const type = view.getUint32(at + 4);
      let length = view.getUint32(at);
      const header = length === 1 ? 16 : 8;
      if (length === 1) length = Number(view.getBigUint64(at + 8));
      if (length < header || at + length > end) throw Error('mp4_index');
      // moov, trak, mdia, minf, stbl
      if ([0x6d6f6f76, 0x7472616b, 0x6d646961, 0x6d696e66, 0x7374626c].includes(type))
        visit(at + header, at + length, depth + 1);
      if (type === 0x7374737a || type === 0x73747a32) {
        // stsz, stz2
        if (length < header + 12) throw Error('mp4_index');
        samples += view.getUint32(at + header + 8);
        if (samples > 900000) throw Error('mp4_samples');
      }
      at += length;
    }
  }
  visit(0, bytes.length, 0);
}

// Fetch only the container index. A non-faststart MP4 may put moov after
// gigabytes of media data. Never walk mdat or allocate its advertised size.
export async function mp4Index(range: ReturnType<typeof rangeReader>, size: number) {
  const file = createFile();
  file.onError = () => {
    throw Error('mp4_index');
  };
  let base = 0;
  let at = 0;
  for (let boxes = 0; boxes < 64 && at + 8 <= size; boxes++) {
    const header = new DataView((await range(at, 8)).buffer);
    let length = header.getUint32(0);
    const type = header.getUint32(4);
    if (length === 1) {
      length = Number(new DataView((await range(at + 8, 8)).buffer).getBigUint64(0));
      if (length < 16) throw Error('mp4_header');
    }
    if (length < 8 || length > size - at) throw Error('mp4_header');
    if (type === 0x66747970 || type === 0x6d6f6f76) {
      // ftyp, moov
      if (base + length > 12 * MiB || (type === 0x66747970 && length > 4096)) throw Error('mp4_index');
      const bytes = await range(at, length);
      if (type === 0x6d6f6f76) checkIndex(bytes);
      file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(bytes.buffer, base));
      base += length;
      if (type === 0x6d6f6f76) {
        if (!file.ftyp || !file.moov) throw Error('mp4_index');
        const info = file.getInfo();
        const duration = info.duration / info.timescale;
        if (info.isFragmented || !Number.isFinite(duration) || duration <= 0 || !info.videoTracks.length)
          throw Error('mp4_tracks');
        const tracks = [info.videoTracks[0], ...info.audioTracks.slice(0, 1)].map((track) => {
          const samples = file.getTrackSamplesInfo(track.id);
          if (!samples.length || !track.timescale) throw Error('mp4_samples');
          file.setSegmentOptions(track.id, null, {});
          return { samples, id: track.id, codec: track.codec, scale: track.timescale, next: 0 };
        });
        return { file, tracks, duration };
      }
    }
    at += length;
  }
  throw Error('mp4_index');
}

export function seekSample(samples: Sample[], time: number) {
  let lo = 0;
  let hi = samples.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (samples[mid].dts <= time) lo = mid;
    else hi = mid;
  }
  while (lo && !samples[lo].is_sync) lo--;
  return lo;
}

function change(buffer: SourceBuffer, signal: AbortSignal, action: () => void) {
  return new Promise<void>((resolve, reject) => {
    const clean = () => {
      signal.removeEventListener('abort', fail);
      buffer.removeEventListener('updateend', done);
      buffer.removeEventListener('error', fail);
    };
    const done = () => {
      clean();
      resolve();
    };
    const fail = () => {
      clean();
      reject(Error('mp4_append'));
    };
    signal.addEventListener('abort', fail);
    buffer.addEventListener('updateend', done);
    buffer.addEventListener('error', fail);
    try {
      signal.throwIfAborted();
      action();
    } catch {
      fail();
    }
  });
}

// Remux without transcoding. Keep the encrypted range reader and the original
// file on the Connector. Nothing is published at an externally accessible URL.
export async function playMp4(
  source: MediaSource,
  video: HTMLMediaElement,
  read: Read,
  size: number,
  signal: AbortSignal,
) {
  const range = rangeReader(read, size, signal);
  const { file, tracks, duration } = await mp4Index(range, size);
  const mime = 'video/mp4; codecs="' + tracks.map((track) => track.codec).join(', ') + '"';
  if (!MediaSource.isTypeSupported(mime)) throw Error('mp4_codec');
  signal.throwIfAborted();
  const buffer = source.addSourceBuffer(mime);
  source.duration = duration;
  file.onSegment = () => {};
  await change(buffer, signal, () => buffer.appendBuffer(file.initializeSegmentation().buffer));
  let seek = false;
  let wake: (() => void) | undefined;
  const notify = () => wake?.();
  const jump = () => {
    const ranges = buffer.buffered;
    for (let i = 0; i < ranges.length; i++) {
      if (ranges.start(i) <= video.currentTime && video.currentTime < ranges.end(i)) return;
    }
    seek = true;
    notify();
  };
  video.addEventListener('seeking', jump, { signal });
  video.addEventListener('timeupdate', notify, { signal });
  video.addEventListener('play', notify, { signal });
  signal.addEventListener('abort', notify, { once: true });
  while (!signal.aborted) {
    const time = video.currentTime;
    if (seek) {
      seek = false;
      if (buffer.buffered.length) await change(buffer, signal, () => buffer.remove(0, Infinity));
      for (const track of tracks) track.next = seekSample(track.samples, time * track.scale);
    }
    const startTime = (track: (typeof tracks)[number]) =>
      (track.samples[track.next]?.dts ?? Infinity) / track.scale;
    const track = tracks.reduce((a, b) => (startTime(a) <= startTime(b) ? a : b));
    const start = startTime(track);
    if (start === Infinity && source.readyState === 'open') source.endOfStream();
    if (start > time + (video.paused ? 0.75 : 8)) {
      await new Promise<void>((resolve) => {
        wake = resolve;
      });
      wake = undefined;
      continue;
    }
    if (buffer.buffered.length && buffer.buffered.start(0) < time - 20)
      await change(buffer, signal, () => buffer.remove(0, time - 10));
    const first = track.next;
    let total = 0;
    try {
      // Short batches keep the audio and video reads inside the same block cache.
      while (track.next < track.samples.length && startTime(track) < start + 0.25 && total < 2 * MiB) {
        if (seek || signal.aborted) break;
        const sample = track.samples[track.next++];
        sample.data = await range(sample.offset, sample.size);
        sample.alreadyRead = sample.size;
        total += sample.size;
      }
      if (seek || signal.aborted) continue;
      const data = file.createFragment(track.id, first, track.next - 1, new DataStream()).buffer;
      await change(buffer, signal, () => buffer.appendBuffer(data));
    } finally {
      for (let i = first; i < track.next; i++) {
        track.samples[i].data = undefined;
        track.samples[i].alreadyRead = 0;
      }
    }
  }
}
