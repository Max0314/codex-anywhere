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
      if (signal.aborted) throw Error('media_cancelled');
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
        const duration = info.fragment_duration
          ? info.fragment_duration.num / info.fragment_duration.den : info.duration / info.timescale;
        if (!info.videoTracks.length) throw Error('mp4_tracks');
        // Fragmented files already contain MSE-ready moof/mdat pairs.
        // Their sample tables and duration in moov are often empty.
        if (info.isFragmented) {
          const codecs = [...info.videoTracks, ...info.audioTracks].map(track => track.codec);
          return { fragmented: true as const, codecs, duration, video: info.videoTracks[0] };
        }
        if (!Number.isFinite(duration) || duration <= 0) throw Error('mp4_tracks');
        const tracks = [info.videoTracks[0], ...info.audioTracks.slice(0, 1)].map((track) => {
          const samples = file.getTrackSamplesInfo(track.id);
          if (!samples.length || !track.timescale) throw Error('mp4_samples');
          file.setSegmentOptions(track.id, null, {});
          return { samples, id: track.id, codec: track.codec, scale: track.timescale, next: 0 };
        });
        return { fragmented: false as const, file, tracks, duration, codecs: tracks.map(t => t.codec) };
      }
    }
    at += length;
  }
  throw Error('mp4_index');
}

// Optional mfra at the end of a fragmented file. Read only the video track's
// random access points. Missing or unusable indexes allow sequential playback.
export async function fragmentPoints(
  range: ReturnType<typeof rangeReader>, size: number, video: { id: number; timescale: number },
) {
  const points: { time: number; offset: number }[] = [];
  if (size < 16 || !video.timescale) return points;
  const footer = new DataView((await range(size - 16, 16)).buffer);
  const length = footer.getUint32(12);
  if (footer.getUint32(4) !== 0x6d66726f || length < 48 || length > Math.min(size, MiB)) return points; // mfro
  const view = new DataView((await range(size - length, length)).buffer);
  if (view.getUint32(4) !== 0x6d667261) return points; // mfra
  for (let at = 8; at + 24 <= length - 16;) {
    const bytes = view.getUint32(at);
    if (bytes < 24 || at + bytes > length - 16) break;
    if (view.getUint32(at + 4) === 0x74667261 && view.getUint32(at + 12) === video.id) { // tfra
      const version = view.getUint8(at + 8);
      const width = version === 1 ? 8 : 4;
      const flags = view.getUint8(at + 19);
      const stride = width * 2 + 3 + (flags & 3) + ((flags >> 2) & 3) + ((flags >> 4) & 3);
      const count = view.getUint32(at + 20);
      if (version > 1 || 24 + count * stride > bytes) break;
      const read = (pos: number) => width === 8 ? Number(view.getBigUint64(pos)) : view.getUint32(pos);
      for (let i = 0; i < count; i++) {
        const pos = at + 24 + i * stride;
        const time = read(pos) / video.timescale;
        const offset = read(pos + width);
        if (!offset || offset >= size - length || (i && time < points[i - 1].time)) return [];
        points.push({ time, offset });
      }
      break;
    }
    at += bytes;
  }
  return points;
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
      if (signal.aborted) throw Error('media_cancelled');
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
  Source: typeof MediaSource,
) {
  const range = rangeReader(read, size, signal);
  const index = await mp4Index(range, size);
  const mime = 'video/mp4; codecs="' + index.codecs.join(', ') + '"';
  if (!Source.isTypeSupported(mime)) throw Error('mp4_codec');
  if (signal.aborted) return;
  const buffer = source.addSourceBuffer(mime);
  if (Number.isFinite(index.duration) && index.duration > 0) source.duration = index.duration;
  if (!index.fragmented) {
    index.file.onSegment = () => {};
    await change(buffer, signal, () => buffer.appendBuffer(index.file.initializeSegmentation().buffer));
  }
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
  source.addEventListener('startstreaming', notify, { signal });
  signal.addEventListener('abort', notify, { once: true });
  const wait = async () => {
    await new Promise<void>(resolve => { wake = resolve; });
    wake = undefined;
  };
  let offset = 0;
  let points: Awaited<ReturnType<typeof fragmentPoints>> | undefined;
  while (!signal.aborted) {
    const time = video.currentTime;
    if ((source as MediaSource & {streaming?: boolean}).streaming === false) {
      await wait();
      continue;
    }
    if (!seek && buffer.buffered.length && buffer.buffered.start(0) < time - 20)
      await change(buffer, signal, () => buffer.remove(0, time - 10));
    const horizon = time + (video.paused ? 0.75 : 8);
    if (index.fragmented) {
      // Let the native parser consume the original fragments incrementally.
      // Look up the optional seek table after first frame delivery, so the
      // initial request never waits for an extra round trip to the file tail.
      if (!points && buffer.buffered.length) {
        points = await fragmentPoints(range, size, index.video).catch(() => []);
        const last = points[points.length - 1];
        // An empty moov has no duration. The final fragment will extend this
        // lower bound with its actual end timestamp as it is appended.
        if (last && !Number.isFinite(source.duration) && last.time > buffer.buffered.end(buffer.buffered.length - 1))
          source.duration = last.time;
        continue;
      }
      if (seek && (points?.length || (buffer.buffered.length && time < buffer.buffered.start(0)))) {
        if (source.readyState === 'open') buffer.abort();
        if (buffer.buffered.length) await change(buffer, signal, () => buffer.remove(0, Infinity));
        offset = 0;
        for (const point of points ?? []) {
          if (point.time > time) break;
          offset = point.offset;
        }
      }
      seek = false;
      if (offset === size) {
        if (source.readyState === 'open') source.endOfStream();
        await wait();
      } else if (buffer.buffered.length && buffer.buffered.end(buffer.buffered.length - 1) > horizon) {
        await wait();
      } else {
        const bytes = await read(offset);
        if (!bytes.length) throw Error('mp4_empty');
        await change(buffer, signal, () => buffer.appendBuffer(bytes as Uint8Array<ArrayBuffer>));
        offset += bytes.length;
      }
      continue;
    }
    const {file, tracks} = index;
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
    if (start > horizon) {
      await wait();
      continue;
    }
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
