import assert from 'node:assert/strict';
import test from 'node:test';
import { BulkLink } from '../src/shared/bulk-link.js';
import { createBrowserPath, retryServers } from '../src/shared/rtc-path.js';
import { recentTransfers, recentVideos, transferSample } from '../src/shared/transfer-sample.js';
import { transferWait, transferWindow } from '../web/src/download-resume.js';
import { NetworkMeter } from '../web/src/network-meter.js';

const sdp = 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=fingerprint:sha-256 test\r\n';
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const fail = () => assert.fail('unexpected transport error');
test('video readings count only the bound lease and keep recovered errors without file metadata', () => {
  const meter = new NetworkMeter();
  const v = meter.beginVideo();
  v.route('ranges');
  v.issue('unread');
  v.route('segments');
  v.bind('secret');
  meter.selected('ipv6');
  const transfer = (id: string, binary: boolean) => {
    meter.request({requestId:id, action:'file.download.chunk', payload:{downloadId:id}});
    const frame = { requestId:id, type:'response', ok:true, data:{offset:0,nextOffset:3,done:true,data:'YWJj'} };
    if (binary) meter.decoded(frame, 3, true, 0);
    meter.response(frame);
  };
  transfer('unrelated', true);
  transfer('secret', true);
  transfer('secret', false);
  v.frame(215);
  v.stall();
  v.end();
  transfer('secret', true);
  const row = meter.snapshot().videos[0];
  assert.equal(row.direct, 3);
  assert.equal(row.relay, 3);
  assert.equal(row.switches, 1);
  assert.equal(row.stage, 'closed');
  assert.equal(row.firstFrameMs, 215);
  assert.equal(row.stalls, 1);
  assert.equal(row.fault, 'unread');
  const sample = transferSample({ path:'unknown', videos:Array(9).fill({...row, name:'secret'}) });
  assert.equal(sample?.videos?.length, 6);
  assert.doesNotMatch(JSON.stringify(sample), /secret/);
  assert.deepEqual(recentVideos([row], row.at + 86400001), []);
  assert.deepEqual(recentVideos([{ ...row, fault:'private' },{...row, ms:-1}]), []);
});
test('a preview can resume diagnostic attribution only on its original browser and PC', () => {
  const a = new NetworkMeter(), b = new NetworkMeter(), other = new NetworkMeter();
  a.scope('one', 'pc1');
  b.scope('one', 'pc1');
  other.scope('one', 'pc2');
  const v = a.beginVideo();
  v.bind('example');
  b.resumeVideo(v);
  other.resumeVideo(v);
  v.frame(10);
  v.end();
  assert.equal(b.snapshot().videos[0].firstFrameMs, 10);
  assert.equal(other.snapshot().videos.length, 0);
});
function setup() {
  const signals: Record<string, any>[] = [];
  const events: string[] = [];
  const peers: Peer[] = [];
  class Peer {
    constructor(readonly config: { iceServers: unknown[] }) {
      peers.push(this);
    }
    channel = { onopen() {}, readyState: 'open' };
    localDescription = { sdp };
    iceGatheringState = 'complete';
    connectionState = 'new';
    closed = false;
    received: string[] = [];
    createDataChannel() {
      return this.channel;
    }
    async createOffer() {
      return this.localDescription;
    }
    onconnectionstatechange() {}
    onicecandidate?(event: any): void;
    async setLocalDescription() {
      this.onicecandidate?.({ candidate: { candidate: 'candidate:local' } });
    }
    async setRemoteDescription() {}
    async addIceCandidate({ candidate }: { candidate: string }) {
      this.received.push(candidate);
    }
    close() {
      this.closed = true;
    }
  }
  const link = new BulkLink(
    (f) => !!signals.push(f.data),
    () => true,
    fail,
    fail,
  );
  link.direct = createBrowserPath(link, Peer, undefined, (event) => events.push(event));
  return { direct: link.direct, signals, events, peers };
}
test('legacy negotiation uses full SDP, incremental negotiation queues early candidates, ignores stale signals', async (t) => {
  const { direct, signals, peers } = setup();
  t.after(() => direct.close());
  direct.preheat!();
  await flush();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].trickle, undefined);
  direct.signal({ support: 1, available: true });
  direct.changed!(true);
  await flush();
  assert.equal(peers[0].closed, true);
  assert.equal(signals[1].trickle, 1);
  assert.equal(signals[2].candidate, 'candidate:local');
  const id = signals[1].id;
  direct.signal({ id: signals[0].id, lost: 'ice' });
  direct.signal({ id, candidate: 'candidate:bad\r\nsecond' });
  direct.signal({ id, candidate: 'candidate:remote' });
  assert.deepEqual(peers[1].received, []);
  direct.signal({ id, answer: sdp });
  await flush();
  assert.deepEqual(peers[1].received, ['candidate:remote']);
  const waiting = direct.prefer!(500, new AbortController().signal);
  peers[1].channel.onopen();
  await waiting;
  direct.changed!(false);
  assert.equal(peers.length, 2);
  assert.equal(direct.ready!(), true);
});
test('cold preheat stops on failure, user action retries at once, jitter survives and outages back off', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const { direct, peers, events } = setup();
  t.after(() => direct.close());
  direct.preheat!();
  await flush();
  direct.slow('ice');
  t.mock.timers.tick(3000);
  assert.equal(peers.length, 1);
  direct.warm();
  assert.equal(peers[1].config.iceServers, retryServers);
  await flush();
  peers[1].channel.onopen();
  peers[1].connectionState = 'disconnected';
  peers[1].onconnectionstatechange();
  t.mock.timers.tick(900);
  peers[1].connectionState = 'connected';
  peers[1].onconnectionstatechange();
  t.mock.timers.tick(600);
  assert.equal(direct.ready!(), true);
  peers[1].connectionState = 'disconnected';
  peers[1].onconnectionstatechange();
  t.mock.timers.tick(1200);
  assert.equal(events.at(-1), 'lost');
  direct.warm();
  t.mock.timers.tick(1999);
  assert.equal(peers.length, 2);
  t.mock.timers.tick(1);
  assert.equal(peers.length, 3);
  direct.close();
  t.mock.timers.tick(90000);
  assert.equal(peers.length, 3);
});
test('cold download budget and cancellation do not abandon the parallel ICE attempt', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100000 });
  const { direct, peers } = setup();
  t.after(() => direct.close());
  const abort = new AbortController();
  const wait = direct.prefer!(500, abort.signal);
  t.mock.timers.tick(500);
  await wait;
  assert.equal(peers[0].closed, false);
  const again = direct.prefer!(500, abort.signal);
  abort.abort();
  await again;
  direct.signal({ support: 1, available: false });
  direct.warm();
  assert.equal(peers.length, 1);
  assert.equal(peers[0].closed, true);
  assert.deepEqual(
    [1, 1e6, 65e6, 200e6].map((n) => transferWait(n, true)),
    [0, 200, 500, 800],
  );
  assert.equal(transferWindow(5, 60, true), 6);
  assert.equal(transferWindow(5, 60, false), 4);
  assert.equal(transferWindow(6, 850, true), 2);
});
test('losing a peer immediately replays just the outstanding ciphertext and discards late duplicates', (t) => {
  const output: string[] = [],
    packets: Uint8Array[] = [];
  const sender = new BulkLink(
    (f) => {
      receiver.accept(f);
      return true;
    },
    (p) => {
      receiver.receive(p);
      return true;
    },
    fail,
    fail,
  );
  const receiver = new BulkLink(
    (f) => {
      sender.accept(f);
      return true;
    },
    () => true,
    (f) => output.push(f.requestId),
    fail,
  );
  t.after(() => {
    sender.close();
    receiver.close();
  });
  sender.direct = {
    warm() {},
    slow() {},
    close() {},
    signal() {},
    ready: () => true,
    send: (p) => !!packets.push(p),
  };
  const data = Buffer.alloc(8192).toString('base64');
  for (const requestId of ['a', 'b', 'c']) sender.send({ type: 'response', data: { data }, requestId });
  receiver.receive(packets[0], true);
  assert.equal(sender.fastPath, true);
  sender.directLost();
  sender.directLost();
  assert.equal(sender.fastPath, false);
  for (const p of packets) receiver.receive(p, true);
  assert.equal(sender.counts.fallback, 2);
  assert.deepEqual(output, ['a', 'b', 'c']);
});
test('recent diagnostics strip arbitrary data, expire, and keep at most twelve entries', () => {
  const at = Date.now();
  const event = { at, event: 'ready', path: 'ipv6', bytes: 0, ms: 123, ip: 'secret', file: 'private' };
  assert.equal(recentTransfers([event], at + 86400001).length, 0);
  assert.equal(recentTransfers([{ ...event, event: 'private' }]).length, 0);
  const sample = transferSample({ path: 'ipv6', recent: Array(22).fill(event) });
  assert.equal(sample?.recent?.length, 12);
  assert.doesNotMatch(JSON.stringify(sample), /secret|private/);
  const m = new NetworkMeter();
  m.pathEvent('starting');
  m.pathEvent('ready', 123);
  m.body(100, false);
  m.body(120, true);
  assert.equal(m.snapshot().attempts, 1);
  assert.equal(m.snapshot().switches, 1);
  assert.equal(m.snapshot().directMs, 123);
});
