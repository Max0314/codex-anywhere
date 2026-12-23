import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { unpack, wire } from '../shared/bulk-link.js';
import { NetworkSampler } from './network-sampler.js';
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LRUCache } from 'lru-cache';
import sirv from 'sirv';
import { WebSocket, WebSocketServer } from 'ws';
import { createConnectorAuthProof, normalizeAuthDeviceId } from '../shared/auth.js';
import { verifyDeviceAuthProof, type DeviceAuthProof } from '../shared/device-auth.js';
import { browserLinkContext } from '../shared/browser-link.js';
import { enginePolicy } from './engine-policy.js';
import {
  BROWSER_PAIRING_ID_PATTERN,
  DEVICE_KEY_AUTH_CONTEXT,
  createBrowserPairingProof,
} from '../shared/pairing-auth.js';
import {
  createProtocolOffer,
  requireCurrentProtocol,
  type CurrentProtocol,
} from '../shared/protocol-contract.js';
import { OwnerAccess, ownerAuthorizationCloseCode, type OwnerLease } from './owner-access.js';
import { DeviceRegistry } from './device-registry.js';
import { ACTIVITY_INTERVAL_MS, DeviceActivity, deviceActivityPath } from './device-activity.js';
import { currentWebSocketSource, handleHttpRequest, normalizeUiLanguage } from './http.js';
import {
  MAX_FRAME_BYTES,
  createId,
  parseFrame,
  publicError,
  safeSend,
  secretMatches,
} from '../shared/protocol.js';

const moduleDir = resolve(fileURLToPath(new URL('.', import.meta.url)));
const defaultPublicDir = resolve(moduleDir, '../../dist');
const AUTH_FAILURE_LIMIT = 8;
const AUTH_FAILURE_WINDOW_MS = 5 * 60_000;
const AUTH_LOCK_MS = 15 * 60_000;
const AUTH_MAX_TRACKED_ADDRESSES = 4_096;
const AUTH_SESSION_MAX_AGE_MS = 60 * 60_000;

type JsonObject = Record<string, any>;
type AliveWebSocket = WebSocket & { isAlive?: boolean };
type AuthenticatedDevice = Pick<DeviceAuthProof, 'id' | 'publicKey'>;
type SocketMeta =
  | { role: 'client'; id: string; device: AuthenticatedDevice }
  | { role: 'connector'; deviceId: string; device: AuthenticatedDevice };
type BridgeServerOptions = {
  extensionOrigins?: string[];
  connectorToken?: unknown;
  publicDir?: string;
  uiLanguage?: unknown;
  trustProxy?: boolean;
  authFailureLimit?: number;
  authFailureWindowMs?: number;
  authLockMs?: number;
  authMaxEntries?: number;
  sessionMaxAgeMs?: number;
  heartbeatIntervalMs?: number;
  clock?: () => number;
  deviceRegistryPath?: string | null;
  deviceRegistry?: DeviceRegistry;
};

type AuthLimiterOptions = {
  limit?: number;
  windowMs?: number;
  lockMs?: number;
  maxEntries?: number;
  clock?: () => number;
};
type AuthEntry = { failures: number; windowStartedAt: number; lockedUntil: number };

export function createBridgeServer(options: BridgeServerOptions = {}) {
  const extensionOrigins = options.extensionOrigins ?? (process.env.BRIDGE_EXTENSION_ORIGINS || '').split(',').map((value) => value.trim()).filter(Boolean);
  if (extensionOrigins.some((origin) => !/^chrome-extension:\/\/[a-p]{32}$/.test(origin))) throw new Error('invalid_extension_origin_allowlist');
  const connectorToken = String(options.connectorToken || process.env.BRIDGE_CONNECTOR_TOKEN || '');
  const accountAccess = ['owner', 'account'].includes(process.env.ACCESS_MODE || '');
  if (!accountAccess && connectorToken.length < 32) throw new Error('BRIDGE_CONNECTOR_TOKEN must contain at least 32 characters');
  const publicDir = resolve(options.publicDir || defaultPublicDir);
  const staticHandler = sirv(publicDir, {
    dev: !existsSync(publicDir),
    etag: true,
    gzip: true,
    brotli: true,
    single: true,
    setHeaders(response, pathname) {
      const cacheableAsset = /\.[^/]+$/.test(pathname)
        && !pathname.endsWith('.html');
      response.setHeader('cache-control', cacheableAsset ? 'public, max-age=3600' : 'no-store');
    },
  });
  const uiLanguage = normalizeUiLanguage(options.uiLanguage ?? process.env.CODEX_UI_LANGUAGE);
  const configuredRegistryPath = options.deviceRegistryPath !== undefined
    ? options.deviceRegistryPath
    : process.env.BRIDGE_DEVICE_REGISTRY_FILE || (
      options.connectorToken ? null : resolve('data/devices.json')
    );
  const deviceRegistry = options.deviceRegistry || new DeviceRegistry(configuredRegistryPath);
  const owner = accountAccess ? new OwnerAccess(deviceRegistry) : null;
  const leases = new Map<AliveWebSocket, OwnerLease>();
  const deviceActivity = new DeviceActivity(deviceActivityPath(deviceRegistry.filePath), () => owner?.multiAccount ? owner.activeDevices() : deviceRegistry.listApproved(), options.clock);
  let activityTimer: ReturnType<typeof setInterval> | undefined;
  const connectors = new Map<string, AliveWebSocket>();
  const clients = new Map<string, AliveWebSocket>();
  const socketMeta = new WeakMap<AliveWebSocket, SocketMeta>();
  const activeClients = () => new Map([...clients].filter(([, socket]) => !owner || leases.has(socket) && owner.valid(leases.get(socket)!)));
  const activeTarget = (socket?: AliveWebSocket) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (!owner) return socket;
    const lease = leases.get(socket);
    return lease && !lease.legacy && owner.valid(lease) ? socket : undefined;
  };
  const activeConnectors = () => new Map([...connectors].filter(([, socket]) => !owner || leases.has(socket) && !leases.get(socket)!.legacy && owner.valid(leases.get(socket)!)));
  const notifyPeers=new WeakSet<AliveWebSocket>();
  const sampler=new NetworkSampler<AliveWebSocket>();
  if(owner?.multiAccount){
    const connection=(d:import('./account-state.js').AccountDevice)=>{
      const socket=connectors.get(connectorKey(d.sub,d.routeId!));
      const lease=socket&&leases.get(socket);
      if(socket && lease && lease.device.id===d.id && owner.valid(lease) && socket.readyState===WebSocket.OPEN)return socket;
    };
    owner.notices.available=d=>notifyPeers.has(connection(d)!);
    owner.notices.update=(d,config)=>{
      const socket=connection(d);
      if(socket&&notifyPeers.has(socket))safeSend(socket,{type:'relay.notify.config',config});
    };
    owner.rollout.online=d=>Boolean(connection(d));
    owner.rollout.collectNetwork=async()=>{
      const results=await sampler.read([...activeClients().values()],(socket,challenge)=>{
        safeSend(socket,{type:'relay.network.read',challenge});
      });
      const devices=owner.activeDevices();
      return results.flatMap(row=>{
        const lease=row && leases.get(row.client);
        if(!row||!lease||!owner.valid(lease)||lease.device.role!=='client')return [];
        const d=devices.find(d=>d.role==='connector'&&d.sub===lease.device.sub&&d.routeId===row.route);
        return d&&connection(d)?[{device:d,sample:row.data}]:[];
      });
    };
    owner.rollout.deliver=(d,action)=>safeSend(connection(d),{type:'relay.update.command',action,policy:owner.rollout.policy(d)});
  }
  const sendPresence = () => {
    const active = activeConnectors();
    if (!owner?.multiAccount) {
      broadcastPresence(activeClients(), active, deviceRegistry);
      return;
    }
    for (const socket of activeClients().values()) {
      const lease = leases.get(socket)!;
      safeSend(socket, { type: 'presence', ...accountInventory(owner, lease.device.sub, active) });
    }
  };
  const trustProxy = options.trustProxy ?? process.env.BRIDGE_TRUST_PROXY === '1';
  const sessionMaxAgeMs = positiveInteger(
    options.sessionMaxAgeMs ?? Number(process.env.BRIDGE_SESSION_MAX_AGE_MS),
    AUTH_SESSION_MAX_AGE_MS,
  );
  const heartbeatIntervalMs = positiveInteger(options.heartbeatIntervalMs, 30_000);
  const authLimiter = new AuthFailureLimiter({
    limit: options.authFailureLimit,
    windowMs: options.authFailureWindowMs,
    lockMs: options.authLockMs,
    maxEntries: options.authMaxEntries,
    clock: options.clock,
  });

  const httpServer = createServer(async (request, response) => {
    if (owner && await owner.handle(request, response)) return;
    handleHttpRequest({
      request, response, trustProxy, uiLanguage, staticHandler, extensionOrigins,
    });
  });
  const webSocketServer = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: false,
  });

  httpServer.on('upgrade', (request, socket, head) => {
    let url;
    try {
      url = new URL(request.url || '/', 'http://localhost');
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (request.method !== 'GET' || !(owner ? ['/ws', '/ws/browser', '/ws/connector'].includes(url.pathname) : url.pathname === '/ws') || !originAllowed(request, extensionOrigins)) {
      if (url.pathname === '/ws') socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    webSocketServer.handleUpgrade(request, socket, head, (webSocket) => {
      webSocketServer.emit('connection', webSocket, request);
    });
  });

  webSocketServer.on('connection', (rawSocket, request) => {
    const socket = rawSocket as AliveWebSocket;
    const clientAddress = getClientAddress(request, trustProxy);
    if (authLimiter.isBlocked(clientAddress)) {
      socket.close(4429, 'authentication temporarily locked');
      return;
    }
    const authTimer = setTimeout(() => socket.close(4001, 'authentication timeout'), 10_000);
    let sessionTimer: NodeJS.Timeout | undefined;
    authTimer.unref?.();
    const authChallenge = randomBytes(32).toString('hex');
    socket.isAlive = true;
    socket.on('pong', () => { socket.isAlive = true; deviceActivity.seen(socket); });

    let authenticating = false;
    socket.on('message', async (data, binary) => {
      try {
        const message = binary && Buffer.isBuffer(data) ? binaryRoute(data) : parseFrame(data);
        const meta = socketMeta.get(socket);
        if (!meta) {
          if (authenticating) return;
          authenticating = true;
          if (owner) {
            const lease = await owner.authorize(request, message, authChallenge);
            if (socket.readyState !== WebSocket.OPEN || !owner.valid(lease)) return;
            leases.set(socket, lease);
          }
          if (authLimiter.isBlocked(clientAddress)) {
            socket.close(4429, 'authentication temporarily locked');
            return;
          }
          const authenticated = authenticateSocket({
            socket, message, connectorToken, authChallenge, ownerMode: Boolean(owner) && !leases.get(socket)?.legacy,
            connectors, clients, socketMeta, authTimer,
            authLimiter, clientAddress, deviceRegistry,
            account: owner?.multiAccount && !leases.get(socket)?.legacy ? { access: owner, lease: leases.get(socket)!, connectors: activeConnectors() } : undefined,
            extensionOrigin: extensionOrigins.includes(String(request.headers.origin)) ? String(request.headers.origin) : '',
          });
          if (authenticated) {
            const identity = socketMeta.get(socket)!;
            deviceActivity.connected(socket, identity.role, identity.device.id);
            if(owner?.multiAccount && identity.role==='connector')owner.rollout.connect(leases.get(socket)!.device);
            sessionTimer = setTimeout(() => socket.close(4005, 'authentication expired'), sessionMaxAgeMs);
            sessionTimer.unref?.();
            sendPresence();
          }
          return;
        }
        if (owner && (!leases.has(socket) || !owner.valid(leases.get(socket)!))) { socket.close(1013, 'authorization verification pending'); return; }
        deviceActivity.seen(socket);
        if (owner && leases.get(socket)?.legacy) return;
        if (binary) {
          if (!owner?.multiAccount || !Buffer.isBuffer(data)) throw Error('bulk_unavailable');
          const sub=leases.get(socket)!.device.sub;
          const {route,body}=message;
          const target=activeTarget(meta.role==='client'?connectors.get(connectorKey(sub,route)):clients.get(route));
          if(meta.role==='connector' && connectors.get(connectorKey(sub,meta.deviceId))!==socket)return;
          if(!target||leases.get(target)?.device.sub!==sub||target.readyState!==WebSocket.OPEN)return;
          if(target.bufferedAmount>12*1024*1024){target.close(1013,'bulk congestion');return;}
          target.send(wire(meta.role==='client'?meta.id:meta.deviceId,body));
          return;
        }
        if(owner?.multiAccount&&meta.role==='client'&&message.type==='relay.network.sample'){
          sampler.receive(socket,message);return;
        }
        if(owner?.multiAccount&&meta.role==='connector'&&['relay.notify.hello','relay.notify.event'].includes(message.type)){
          const d=leases.get(socket)!.device;
          if(connectors.get(connectorKey(d.sub,meta.deviceId))!==socket)return;
          if(message.type==='relay.notify.hello'){
            notifyPeers.add(socket);owner.notices.update(d,owner.notices.config(d));
          }else if(notifyPeers.has(socket))await owner.notices.event(d,message.data);
          return;
        }
        if (owner && message.type === 'relay.engine.policy.get' && meta.role === 'connector') {
          const lease = leases.get(socket)!;
          const data = enginePolicy(String(message.target), lease.device.sub, lease.device.id, lease.revision, owner.bindingKey);
          safeSend(socket, { type: 'relay.engine.policy.result', requestId: message.requestId, data });
          return;
        }
        if(owner?.multiAccount && meta.role==='connector' && ['relay.update.hello','relay.update.status'].includes(message.type)){
          const device=leases.get(socket)!.device;
          if(connectors.get(connectorKey(device.sub,meta.deviceId))===socket)
            owner.rollout.receive(device,message.data,message.type==='relay.update.hello');
          return;
        }
        if (owner && message.type === 'relay.release.grant' && meta.role === 'connector') {
          try {
            safeSend(socket, { type: 'relay.release.result', requestId: message.requestId, data: owner.releaseGrant(leases.get(socket)!,message.target,message.channel) });
          } catch {
            safeSend(socket,{type:'relay.release.result',requestId:message.requestId,error:'release_missing'});
          }
          return;
        }
        if (message.type === 'relay.request' && meta.role === 'client') {
          const requestId = String(message.requestId || '').slice(0, 128);
          try {
            if (!owner?.multiAccount && !deviceRegistry.isApproved('client', meta.device)) throw new Error('device_not_approved');
            if (message.action !== 'device.rename') throw new Error('unsupported_relay_action');
            const target = String(message.payload?.deviceId || '');
            const data = owner?.multiAccount
              ? owner.renameConnector(leases.get(socket)!.device.sub, target, message.payload?.label)
              : deviceRegistry.renameConnector(target, message.payload?.label);
            safeSend(socket, { type: 'relay.response', requestId, ok: true, data });
            sendPresence();
          } catch (error) {
            safeSend(socket, { type: 'relay.response', requestId, ok: false, error: publicError(error) });
          }
          return;
        }
        if (message.type === 'ping') {
          safeSend(socket, { type: 'pong', at: Date.now() });
          return;
        }
        if (meta.role === 'client') {
          const sub = owner?.multiAccount ? leases.get(socket)!.device.sub : '';
          const deviceId = String(message.deviceId || 'personal-pc');
          routeClientMessage({ socket, meta, message, deviceId, connector: activeTarget(connectors.get(connectorKey(sub, deviceId))) });
        } else {
          const sub = owner?.multiAccount ? leases.get(socket)!.device.sub : '';
          if (connectors.get(connectorKey(sub, meta.deviceId)) !== socket) return;
          const client = activeTarget(clients.get(String(message.clientId || '')));
          if (!client || (sub && leases.get(client)?.device.sub !== sub)) return;
          routeConnectorMessage({ message, client, meta });
        }
      } catch (error) {
        safeSend(socket, { type: 'error', error: publicError(error) });
        if (!socketMeta.has(socket)) socket.close(owner ? ownerAuthorizationCloseCode(error) : 4403, 'authorization required');
      }
    });

    socket.on('close', () => {
      owner?.forgetBrowserSession(authChallenge);
      clearTimeout(authTimer);
      if (sessionTimer) clearTimeout(sessionTimer);
      const sub = owner?.multiAccount ? leases.get(socket)?.device.sub || '' : '';
      leases.delete(socket);
      deviceActivity.disconnected(socket);
      const meta = socketMeta.get(socket);
      if (!meta) return;
      if (meta.role === 'client') {
        if (clients.get(meta.id) !== socket) return;
        clients.delete(meta.id);
        for (const connector of connectors.values()) {
          const recipient = leases.get(connector);
          if (owner?.multiAccount && (!sub || recipient?.device.sub !== sub || recipient.legacy)) continue;
          safeSend(connector, { type: 'client.disconnected', clientId: meta.id });
        }
      }
      if (meta.role === 'connector' && connectors.get(connectorKey(sub, meta.deviceId)) === socket) connectors.delete(connectorKey(sub, meta.deviceId));
      sendPresence();
    });
    safeSend(socket, {
      type: 'auth.challenge', challenge: authChallenge, protocol: createProtocolOffer(undefined, Boolean(owner) && request.url !== '/ws'),
      ...(owner?.expectBrowserSession(request,authChallenge) ? {browserSession:1}:{}),
    });
  });

  owner && (owner.onRevoke = (role, id, sub) => { for (const [socket, lease] of leases) if (lease.device.role === role && lease.device.id === id && lease.device.sub === sub) socket.close(4403, 'device revoked'); });
  const renewals = new Set<AliveWebSocket>();
  const renewalTimer = setInterval(() => {
    if (!owner) return;
    for (const [socket, lease] of leases) {
      const ahead = lease.sessionHash ? 3000 : 10000;
      if (renewals.has(socket) || Date.now() + ahead < lease.expires) continue;
      renewals.add(socket);
      void owner.renew(lease).catch(error => socket.close(ownerAuthorizationCloseCode(error), 'authorization verification failed')).finally(() => renewals.delete(socket));
    }
  }, 1000);
  renewalTimer.unref();
  const heartbeat = setInterval(() => {
    for (const rawSocket of webSocketServer.clients) {
      const socket = rawSocket as AliveWebSocket;
      const meta = socketMeta.get(socket);
      if (meta && (!owner?.multiAccount || leases.get(socket)?.legacy) && !deviceRegistry.isApproved(meta.role, meta.device)) {
        socket.close(4403, 'device approval revoked');
        continue;
      }
      if (socket.isAlive === false) {
        socket.terminate();
        continue;
      }
      socket.isAlive = false;
      socket.ping();
    }
    sendPresence();
  }, heartbeatIntervalMs);
  heartbeat.unref?.();

  return {
    httpServer, webSocketServer, connectors, clients, deviceRegistry, deviceActivity,
    async listen(port = 3300, host = '127.0.0.1') {
      await new Promise<void>((resolveListen, reject) => {
        const onError = (error: Error) => reject(error);
        httpServer.once('error', onError);
        httpServer.listen(port, host, () => {
          httpServer.off('error', onError);
          resolveListen();
        });
      });
      deviceActivity.flush();
      activityTimer = setInterval(() => {
        deviceActivity.flush();
        try {owner?.rollout.flush();} catch {console.error('Cannot save Connector update status');}
      }, ACTIVITY_INTERVAL_MS);
      activityTimer.unref?.();
      return httpServer.address();
    },
    async close() {
      clearInterval(renewalTimer);
      clearInterval(heartbeat);
      clearInterval(activityTimer);
      deviceActivity.stop();
      owner?.rollout.flush();
      for (const socket of webSocketServer.clients) socket.close(1001, 'server shutdown');
      await new Promise<void>((resolveClose) => httpServer.close(() => resolveClose()));
    },
  };
}


function authenticateSocket({
  socket, message, connectorToken, authChallenge,
  connectors, clients, socketMeta, authTimer, authLimiter, clientAddress, deviceRegistry, extensionOrigin, ownerMode = false, account,
}: {
  socket: AliveWebSocket;
  message: JsonObject;
  connectorToken: string;
  authChallenge: string;
  connectors: Map<string, AliveWebSocket>;
  clients: Map<string, AliveWebSocket>;
  socketMeta: WeakMap<AliveWebSocket, SocketMeta>;
  authTimer: NodeJS.Timeout;
  authLimiter: AuthFailureLimiter;
  clientAddress: string;
  deviceRegistry: DeviceRegistry;
  extensionOrigin: string;
  ownerMode?: boolean;
  account?: { access: OwnerAccess; lease: OwnerLease; connectors: Map<string, AliveWebSocket> };
}) {
  const authType = String(message.type || '');
  const role = message.role === 'connector' ? 'connector' : message.role === 'client' ? 'client' : '';
  const deviceId = normalizeAuthDeviceId(message.deviceId);
  let protocol: CurrentProtocol;
  try {
    protocol = requireCurrentProtocol(message.protocol, ownerMode);
  } catch {
    socket.close(4406, 'protocol version unsupported');
    return false;
  }
  const device = message.device && typeof message.device === 'object'
    ? message.device as DeviceAuthProof
    : null;
  if (!role) {
    socket.close(4406, 'device authentication required');
    return false;
  }
  let deviceAuthContext = '';
  let browserPairing: { id: string; verifier: string } | null = null;
  let authMode: 'connector-token' | 'device' | 'pairing' | 'linked';
  let sponsor: DeviceAuthProof | null = null;
  if (authType === 'auth.connector' && role === 'connector') {
    let expectedProof = '';
    try {
      expectedProof = createConnectorAuthProof(connectorToken, authChallenge, deviceId);
    } catch {
      expectedProof = '';
    }
    if (!secretMatches(message.proof, expectedProof)) {
      return rejectAuthentication(socket, authLimiter, clientAddress);
    }
    if (!device) {
      socket.close(4406, 'device authentication required');
      return false;
    }
    deviceAuthContext = String(message.proof || '');
    authMode = 'connector-token';
  } else if (!device) {
    socket.close(4406, 'device authentication required');
    return false;
  } else if (authType === 'auth.device' && (role === 'client' || ownerMode && role === 'connector')) {
    deviceAuthContext = DEVICE_KEY_AUTH_CONTEXT;
    authMode = 'device';
  } else if (authType === 'auth.link' && role === 'client') {
    sponsor = message.sponsor;
    let valid = false;
    try {
      valid = Boolean(sponsor && extensionOrigin && deviceRegistry.isApproved('client', sponsor)
        && verifyDeviceAuthProof(sponsor, { challenge: authChallenge, role: 'client',
          authProof: browserLinkContext(extensionOrigin, device) }));
    } catch { /* Invalid or differently scoped sponsor proof. */ }
    if (!valid) return rejectAuthentication(socket, authLimiter, clientAddress);
    deviceAuthContext = DEVICE_KEY_AUTH_CONTEXT;
    authMode = 'linked';
  } else if (authType === 'auth.enroll' && role === 'client') {
    const pairingId = String(message.pairingId || '');
    if (!BROWSER_PAIRING_ID_PATTERN.test(pairingId)) {
      return rejectAuthentication(socket, authLimiter, clientAddress);
    }
    const verifier = deviceRegistry.getBrowserPairingVerifier(pairingId);
    if (!verifier) return rejectAuthentication(socket, authLimiter, clientAddress);
    let expectedProof = '';
    try {
      expectedProof = createBrowserPairingProof({
        verifier,
        challenge: authChallenge,
        pairingId,
        deviceId: device.id,
        publicKey: device.publicKey,
      });
    } catch {
      expectedProof = '';
    }
    if (!secretMatches(message.proof, expectedProof)) {
      return rejectAuthentication(socket, authLimiter, clientAddress);
    }
    deviceAuthContext = String(message.proof || '');
    browserPairing = { id: pairingId, verifier };
    authMode = 'pairing';
  } else {
    socket.close(4406, 'authentication method unsupported');
    return false;
  }
  let deviceProofValid = false;
  try {
    deviceProofValid = verifyDeviceAuthProof(device, {
      challenge: authChallenge,
      role,
      routeDeviceId: deviceId,
      authProof: deviceAuthContext,
    });
  } catch {
    deviceProofValid = false;
  }
  if (!deviceProofValid) {
    return rejectAuthentication(socket, authLimiter, clientAddress, 4407, 'device authentication failed');
  }
  authLimiter.recordSuccess(clientAddress);
  if (sponsor) {
    if (!deviceRegistry.approveLinkedBrowser(device, sponsor)) return rejectAuthentication(socket, authLimiter, clientAddress);
  } else if (browserPairing) {
    const approved = deviceRegistry.approveBrowserPairing({
      pairingId: browserPairing.id,
      verifier: browserPairing.verifier,
      device,
      label: device.label,
    });
    if (!approved) return rejectAuthentication(socket, authLimiter, clientAddress);
  } else if (!account && !deviceRegistry.isApproved(role, device)) {
    if (authMode === 'connector-token') {
      deviceRegistry.requestPairing({
        role,
        routeDeviceId: deviceId,
        device,
        address: clientAddress,
      });
    }
    safeSend(socket, {
      type: 'auth.pairing',
      role,
      protocol,
    });
    socket.close(4403, 'device approval required');
    return false;
  }
  clearTimeout(authTimer);
  if (role === 'connector') {
    try { if (!account) deviceRegistry.assertConnectorRoute(device, deviceId); }
    catch (error) {
      safeSend(socket, { type: 'error', error: publicError(error) });
      socket.close(4409, (error as Error).message);
      return false;
    }
    const key = connectorKey(account?.lease.device.sub || '', deviceId);
    const previous = connectors.get(key);
    const previousMeta = previous && socketMeta.get(previous);
    if (previousMeta && (previousMeta.device.id !== device.id || previousMeta.device.publicKey !== device.publicKey)) {
      socket.close(4409, 'device_route_conflict');
      return false;
    }
    if (previous && previous !== socket) previous.close(4004, 'connector replaced');
    connectors.set(key, socket);
    socketMeta.set(socket, {
      role, deviceId, device: { id: device.id, publicKey: device.publicKey },
    });
    safeSend(socket, { type: 'auth.ok', role, deviceId, protocol, authMode,...(account?{notices:1}:{}) });
    return true;
  }
  const id = createId('client');
  clients.set(id, socket);
  socketMeta.set(socket, {
    role, id, device: { id: device.id, publicKey: device.publicKey },
  });
  safeSend(socket, {
    type: 'auth.ok', role, clientId: id,
    ...(account ? accountInventory(account.access, account.lease.device.sub, account.connectors)
      : { devices: [...connectors.keys()].sort(), environments: connectorInventory(deviceRegistry, connectors) }),
    protocol,
    authMode,
  });
  return true;
}

function rejectAuthentication(
  socket: AliveWebSocket,
  authLimiter: AuthFailureLimiter,
  clientAddress: string,
  code = 4003,
  reason = 'authentication failed',
) {
  const locked = authLimiter.recordFailure(clientAddress);
  socket.close(locked ? 4429 : code, locked ? 'authentication temporarily locked' : reason);
  return false;
}

function binaryRoute(data:Buffer):JsonObject {
  return {type:'binary',...unpack(data)};
}

function routeClientMessage({ socket, meta, message, connector, deviceId }: {
  socket: AliveWebSocket;
  meta: Extract<SocketMeta, { role: 'client' }>;
  message: JsonObject;
  connector?: AliveWebSocket;
  deviceId: string;
}) {
  if (isSecureClientFrame(message.type)) {
    if (!connector) {
      safeSend(socket, { type: 'channel.error', error: 'connector_offline', deviceId });
      return;
    }
    if (message.type === 'channel.offer') {
      const initiator = message.offer?.initiator;
      if (initiator?.id !== meta.device.id || initiator?.publicKey !== meta.device.publicKey) {
        safeSend(socket, { type: 'channel.error', error: 'secure_channel_identity_mismatch', deviceId });
        return;
      }
      safeSend(connector, { type: message.type, clientId: meta.id, offer: message.offer });
      return;
    }
    if (message.type === 'channel.confirm') {
      safeSend(connector, {
        type: message.type, clientId: meta.id,
        channelId: message.channelId, signature: message.signature,
      });
      return;
    }
    safeSend(connector, { type: message.type, clientId: meta.id, envelope: message.envelope });
    return;
  }
  safeSend(socket, { type: 'error', requestId: message.requestId, error: 'secure_channel_required' });
}

function routeConnectorMessage({ message, client, meta }: {
  message: JsonObject;
  client: AliveWebSocket;
  meta: Extract<SocketMeta, { role: 'connector' }>;
}) {
  if (isSecureConnectorFrame(message.type)) {
    if (message.type === 'channel.accept') {
      const responder = message.accept?.transcript?.responder;
      if (responder?.id !== meta.device.id || responder?.publicKey !== meta.device.publicKey) return;
      safeSend(client, { type: message.type, accept: message.accept, deviceId: meta.deviceId });
      return;
    }
    if (message.type === 'channel.ready' || message.type === 'channel.error') {
      safeSend(client, {
        type: message.type, channelId: message.channelId,
        error: message.error, deviceId: meta.deviceId,
        ...(message.bulk===1 && process.env.BRIDGE_BULK!=='off' ? {bulk:1,direct:process.env.BRIDGE_DIRECT!=='off'}:{}),
      });
      return;
    }
    safeSend(client, { type: message.type, envelope: message.envelope, deviceId: meta.deviceId });
    return;
  }
}

function isSecureClientFrame(type: unknown) {
  return type === 'channel.offer' || type === 'channel.confirm' || type === 'secure';
}

function isSecureConnectorFrame(type: unknown) {
  return type === 'channel.accept' || type === 'channel.ready'
    || type === 'channel.error' || type === 'secure';
}

function connectorKey(sub: string, deviceId: string) {
  return sub ? sub + ':' + deviceId : deviceId;
}

function accountInventory(access: OwnerAccess, sub: string, connectors: Map<string, AliveWebSocket>) {
  const environments = access.activeDevices(sub).flatMap(device => device.role === 'connector' && device.routeId
    ? [{ id: device.routeId, label: device.label, online: connectors.has(connectorKey(sub, device.routeId)) }] : [])
    .sort((left, right) => left.id.localeCompare(right.id));
  return { environments, devices: environments.filter(device => device.online).map(device => device.id) };
}

function broadcastPresence(
  clients: Map<string, AliveWebSocket>,
  connectors: Map<string, AliveWebSocket>,
  registry: DeviceRegistry,
) {
  const payload = {
    type: 'presence',
    devices: [...connectors.keys()].sort(),
    environments: connectorInventory(registry, connectors),
  };
  for (const socket of clients.values()) safeSend(socket, payload);
}

function connectorInventory(registry: DeviceRegistry, connectors: Map<string, AliveWebSocket>) {
  const inventory = new Map<string, { id: string; label: string; online: boolean }>();
  for (const entry of registry.listApproved()) {
    if (entry.role !== 'connector' || !entry.routeDeviceId || inventory.has(entry.routeDeviceId)) continue;
    inventory.set(entry.routeDeviceId, { id: entry.routeDeviceId, label: entry.label, online: connectors.has(entry.routeDeviceId) });
  }
  return [...inventory.values()].sort((a, b) => a.id.localeCompare(b.id));
}


class AuthFailureLimiter {
  limit: number;
  windowMs: number;
  lockMs: number;
  clock: () => number;
  entries: LRUCache<string, AuthEntry>;

  constructor(options: AuthLimiterOptions = {}) {
    this.limit = positiveInteger(options.limit, AUTH_FAILURE_LIMIT);
    this.windowMs = positiveInteger(options.windowMs, AUTH_FAILURE_WINDOW_MS);
    this.lockMs = positiveInteger(options.lockMs, AUTH_LOCK_MS);
    this.clock = options.clock || (() => Date.now());
    this.entries = new LRUCache({
      max: positiveInteger(options.maxEntries, AUTH_MAX_TRACKED_ADDRESSES),
    });
  }

  isBlocked(address: string) {
    const entry = this.entries.get(address);
    if (!entry) return false;
    const now = this.clock();
    if (entry.lockedUntil > now) return true;
    if (entry.lockedUntil || now - entry.windowStartedAt >= this.windowMs) this.entries.delete(address);
    return false;
  }

  recordFailure(address: string) {
    const now = this.clock();
    let entry = this.entries.get(address);
    if (!entry || entry.lockedUntil || now - entry.windowStartedAt >= this.windowMs) {
      entry = { failures: 0, windowStartedAt: now, lockedUntil: 0 };
      this.entries.set(address, entry);
    }
    entry.failures += 1;
    if (entry.failures >= this.limit) entry.lockedUntil = now + this.lockMs;
    this.entries.set(address, entry);
    return entry.lockedUntil > now;
  }

  recordSuccess(address: string) {
    this.entries.delete(address);
  }
}

function getClientAddress(request: IncomingMessage, trustProxy: boolean) {
  if (trustProxy) {
    const forwarded = String(request.headers['x-real-ip'] || '').trim();
    if (isIP(forwarded)) return forwarded;
  }
  return String(request.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
}

function originAllowed(request: IncomingMessage, extensionOrigins: readonly string[] = []) {
  const origin = String(request.headers.origin || '').trim();
  if (!origin) return true;
  if (/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return extensionOrigins.includes(origin);
  try {
    const originUrl = new URL(origin);
    const host = String(request.headers.host || '').trim().toLocaleLowerCase();
    return (originUrl.protocol === 'https:' || originUrl.protocol === 'http:')
      && originUrl.host.toLocaleLowerCase() === host;
  } catch {
    return false;
  }
}

function positiveInteger(value: unknown, fallback: number) {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : fallback;
}

export const internals = {
  AuthFailureLimiter, currentWebSocketSource, getClientAddress, originAllowed,
};
