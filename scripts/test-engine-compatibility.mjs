import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const current = fileURLToPath(new URL('../', import.meta.url));
if (!process.argv[2]) throw new Error('Pass a checkout of the tagged production baseline.');
const baseline = resolve(process.argv[2]);
const loadModule = (root, file) => import(pathToFileURL(resolve(root, file)).href);

async function check(browserRoot, connectorRoot) {
  const [{ BrowserSecureChannel }, { ConnectorSecureChannels }, { createRequestHandler }, browserKeys, connectorKeys] = await Promise.all([
    loadModule(browserRoot, 'web/src/secure-channel-client.ts'),
    loadModule(connectorRoot, 'src/connector/secure-channels.ts'),
    loadModule(connectorRoot, 'src/connector/request-handler.ts'),
    loadModule(browserRoot, 'src/shared/device-auth.ts'),
    loadModule(connectorRoot, 'src/shared/device-auth.ts'),
  ]);
  const session = { id: 'shared-desktop-thread', title: 'Existing Windows session' };
  const turn = { id: 'active-turn', threadId: session.id };
  const approval = { id: 'pending', threadId: session.id };
  const request = createRequestHandler({
    deviceId: 'desktop', mode: 'desktop',
    desktop: { listThreads: async () => [] },
    codex: {
      activeTurns: new Map([[turn.id, turn]]),
      listSessions: async () => [session],
      listSessionTurns: async id => { assert.equal(id, session.id); return { turns: [turn] }; },
      listApprovals: async id => { assert.equal(id, session.id); return { approvals: [approval] }; },
    },
  });
  const toBrowser = [], toConnector = [], received = [];
  const connector = new ConnectorSecureChannels({
    identity: connectorKeys.createDeviceIdentity(), deviceId: 'desktop',
    send: frame => { toBrowser.push(frame); return true; }, handleRequest: request,
  });
  const browser = new BrowserSecureChannel({
    identity: browserKeys.createDeviceIdentity(), routeDeviceId: 'desktop',
    send: frame => { toConnector.push(frame); return true; }, onFrame: frame => received.push(frame),
  });
  const deliver = async () => {
    assert.equal(toConnector.length, 1);
    await connector.handle({ ...toConnector.shift(), clientId: 'phone' });
    while (toBrowser.length) assert.equal(browser.handle(toBrowser.shift()), true);
  };
  assert.equal(browser.start(), true);
  await deliver();
  await deliver();
  assert.equal(browser.isReady(), true);
  const ask = async (action, payload = {}) => {
    assert.equal(browser.sendFrame({ type: 'request', action, payload, requestId: action }), true);
    assert.equal(toConnector[0].type, 'secure');
    assert.equal(toConnector[0].action, undefined);
    await deliver();
    const [ack, response] = received.splice(0);
    assert.equal(ack.type, 'ack');
    assert.equal(response.requestId, action);
    assert.equal(response.ok, true);
    return response.data;
  };
  assert.equal((await ask('connector.status')).activeTurn, true);
  assert.equal((await ask('sessions.list')).sessions[0].id, session.id);
  assert.deepEqual((await ask('session.turns.list', { threadId: session.id })).turns, [turn]);
  assert.deepEqual((await ask('approval.pending', { threadId: session.id })).approvals, [approval]);
}

await check(baseline, current);
await check(current, baseline);
console.log('Tagged and current browser/Connector exchanged encrypted status, sessions, history and approvals both ways.');
