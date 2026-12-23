import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes } from 'node:crypto';
import { BulkLink, wire, unpack } from '../src/shared/bulk-link.js';
import { ConnectorSecureChannels } from '../src/connector/secure-channels.js';
import { createDeviceIdentity } from '../src/shared/device-auth.js';
import { BrowserSecureChannel } from '../web/src/secure-channel-client.js';
import { dataOnly } from '../src/shared/rtc-path.js';
import { uploadFile } from '../web/src/file-upload.js';
import { UPLOAD_CHUNK_BYTES } from '../src/shared/file-upload.js';

const data = randomBytes(384 * 1024).toString('base64');
type Frame = Record<string, any>;
test('history stays on the original channel when cold, otherwise delivers encrypted JSON once across a path loss', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const delivered: Frame[] = [], packets: Uint8Array[] = [], controls: Frame[] = [];
  const fail = () => assert.fail('unexpected failure');
  const receiver = new BulkLink(() => true, fail, f => delivered.push(f), fail);
  const sender = new BulkLink(f => { controls.push(f); return true; },
    p => { receiver.receive(p); return true; }, fail, fail);
  const page = { turns: [{text: '跨网恢复'.repeat(1800)}], nextCursor: 'opaque' };
  const response = { type:'response', requestId:'one', ok:true, data:page };
  assert.equal(sender.sendHistory(response), false);
  sender.direct = {ready:()=>true, warm:fail, signal:fail, slow:fail, close(){},send(p){packets.push(p);return true;}};
  assert.equal(sender.sendHistory({...response,data:{turns:[]}}),false);
  assert.equal(sender.sendHistory(response),true);
  assert.equal(Buffer.from(packets[0]).includes('跨网恢复'),false);
  assert.equal(controls[0].frame.data,null);
  assert.throws(() => receiver.accept(controls[0]), /bulk_control/);
  receiver.receiveHistory = true;
  receiver.receive(packets[0],true);
  assert.equal(delivered.length,0);
  receiver.accept(controls[0]);
  sender.accept({type:'bulk.ack',id:controls[0].meta.id});
  assert.deepEqual(delivered,[response]);
  const second = {...response,requestId:'two'};
  sender.sendHistory(second);
  receiver.accept(controls[1]);
  sender.directLost();
  receiver.receive(packets[1],true);
  t.mock.timers.tick(7000);
  assert.equal(sender.counts.fallback,1);
  assert.deepEqual(delivered,[response,second]);
  receiver.close();
  sender.close();
});

test('encrypted binary path works over old relay negotiation or new relay without an RTC peer', async () => {
  for (const legacy of [false, true]) {
    const a: Frame[] = [],
      b: Frame[] = [],
      received: Frame[] = [];
    const connector = new ConnectorSecureChannels({
      identity: createDeviceIdentity(),
      deviceId: 'pc',
      bulkEnabled: true,
      send: (f) => !!b.push(f),
      handleRequest: async (f) => ({ requestId: f.requestId, type: 'response', ok: true,
        data: { data,...(f.requestId==='real'?{offset:0,nextOffset:384*1024,done:true}:{}) } }),
    });
    const browser = new BrowserSecureChannel({
      identity: createDeviceIdentity(),
      routeDeviceId: 'pc',
      send: (f) => !!a.push(f),
      onFrame: (f) => received.push(f),
    });
    browser.start();
    const process = async () => {
      while (a.length || b.length) {
        if (a.length) await connector.handle({ ...a.shift(), clientId: 'client' });
        if (b.length) {
          const msg = b.shift()!;
          if (msg instanceof Uint8Array) {
            assert.equal(legacy, false);
            const packet = unpack(msg);
            assert.equal(packet.route, 'client');
            assert.equal(packet.body.length, 384 * 1024 + 38);
            assert.equal(Buffer.from(packet.body).includes(Buffer.from(data, 'base64').subarray(0, 32)), false);
            browser.binary('other', packet.body);
            browser.binary('pc', packet.body);
          } else {
            if (legacy) delete msg.bulk;
            browser.handle(msg);
          }
        }
        await new Promise((r) => setImmediate(r));
      }
    };
    await process();
    browser.sendFrame({ type: 'request', action: 'file.download.chunk', requestId: 'req', payload: {} });
    await process();
    assert.equal(received.at(-1)?.data.data === data, true);
    browser.sendFrame({type:'request',action:'file.download.chunk',requestId:'real',payload:{}});
    await process();
    const raw=received.at(-1)?.data.data;
    assert.equal(raw instanceof Uint8Array,!legacy);
    assert.equal(legacy?raw:Buffer.from(raw).toString('base64'),data);
    assert.equal(browser.sample().data.path,legacy?'legacy':'relay');
    browser.clear();
    connector.clear();
  }
});
test('lost direct payload falls back once, does not reorder upload chunks or delay approvals', (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 100_000 });
  const output: string[] = [],
    sent: Uint8Array[] = [];
  const fail = () => assert.fail('transport failed');
  const right = new BulkLink(
    () => true,
    () => true,
    (f) => output.push(f.requestId),
    fail,
  );
  const left = new BulkLink(
    (f) => {
      right.accept(f);
      return true;
    },
    (p) => {
      right.receive(p);
      return true;
    },
    fail,
    fail,
  );
  left.direct = {
    warm() {},
    slow() {},
    close() {},
    signal() {},
    send(p) {
      sent.push(p);
      return sent.length === 1;
    },
  };
  for (const requestId of ['one', 'two'])
    left.send({ type: 'request', action: 'file.upload.chunk', requestId, payload: { data } });
  right.accept({ action: 'file.upload.chunk', requestId: 'tail', payload: { data: 'AA==' } });
  right.accept({ action: 'approval.resolve', requestId: 'approve' });
  assert.deepEqual(output, ['approve']);
  t.mock.timers.tick(1000);
  assert.equal(left.counts.fallback, 0, 'give the direct path time to acknowledge');
  t.mock.timers.tick(1200);
  assert.deepEqual(output, ['approve', 'one', 'two', 'tail']);
  right.receive(sent[0], true);
  assert.deepEqual(output, ['approve', 'one', 'two', 'tail']);
  assert.equal(left.counts.fallback, 1);
  left.close();
  right.close();
});
test('direct payload corruption and invalid routes are rejected', () => {
  assert.throws(() => wire('bad/route', new Uint8Array()));
  assert.throws(() => unpack(new Uint8Array(11)));
  assert.equal(dataOnly('m=audio 9 RTP'), false);
  let rejected = 0;
  const right = new BulkLink(
    () => true,
    () => true,
    () => assert.fail(),
    () => rejected++,
  );
  const left = new BulkLink(
    (f) => {
      right.accept(f);
      return true;
    },
    (p) => {
      p[66] ^= 1;
      right.receive(p);
      return true;
    },
    () => {},
    () => {},
  );
  left.send({ type: 'response', data: { data } });
  assert.equal(rejected, 1);
  left.close();
  right.close();
});
test('upload sends a bounded window and waits for the tail before committing', async () => {
  const file = new File([randomBytes(UPLOAD_CHUNK_BYTES * 5 + 1)], 'demo.bin');
  let pending = 0,
    max = 0;
  const offsets: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const fake = async (action: string, payload: Frame) => {
    if (action.endsWith('begin')) return { window: 4, uploadId: 'id', chunkBytes: UPLOAD_CHUNK_BYTES };
    if (action.endsWith('chunk')) {
      offsets.push(payload.offset);
      max = Math.max(max, ++pending);
      if (pending === 4) release();
      await gate;
      pending--;
      return { nextOffset: Math.min(file.size, payload.offset + UPLOAD_CHUNK_BYTES) };
    }
    assert.equal(pending, 0);
    return { size: file.size, path: 'demo.bin', sha256: 'a'.repeat(64) };
  };
  await uploadFile(
    file,
    fake as any,
    () => {},
    () => true,
    async () => {},
  );
  assert.equal(max, 4);
  assert.deepEqual(
    offsets,
    Array.from({ length: 6 }, (_, i) => i * UPLOAD_CHUNK_BYTES),
  );
});
