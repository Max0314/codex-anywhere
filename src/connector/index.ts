import { WebSocket } from 'ws';
import { unpack } from '../shared/bulk-link.js';
import { TaskMonitor } from './task-monitor.js';
import { BrowserSessionBroker } from '../browser-control/session-broker.js';
import { startBrowserEndpoint } from '../browser-control/local-endpoint.js';
import { CodexAppServer } from './codex-app-server.js';
import { CodexDesktopClient } from './codex-desktop.js';
import { readImageAttachment, saveImageAttachment, resolveNativeImageAttachment } from './attachments.js';
import { desktopSummary } from './desktop-controls.js';
import { FileUploadManager, UPLOAD_DIRECTORY } from './file-uploads.js';
import { loadConnectorConfig } from './config.js';
import { DownloadManager } from './file-downloads.js';
import { generatedImagesDirectory } from './generated-images.js';
import { readVisualization, visualizationsDirectory } from './visualizations.js';
import { acquireConnectorInstanceLock } from './instance-lock.js';
import { loadOrCreateConnectorDeviceIdentity } from './device-identity.js';
import { createRequestHandler } from './request-handler.js';
import { monitorConnectorSocket, scheduleReferencedRetry } from './reconnect.js';
import { changesConnectorState, ConnectorSecureChannels } from './secure-channels.js';
import { connectorSessionModelSettingsPath, connectorDesktopMessageModelSettingsPath } from './session-model-settings.js';
import { createConnectorAuthProof } from '../shared/auth.js';
import { createDeviceAuthProof } from '../shared/device-auth.js';
import {
  requireCurrentProtocol,
} from '../shared/protocol-contract.js';
import {
  MAX_FRAME_BYTES, parseFrame, safeSend,
} from '../shared/protocol.js';
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import { desktopCodexBinary, resolveCodexExecutable, windowsCodexSource, type WindowsCodexSource } from './codex-executable.js';
import { configuredEngineBinary } from './engine-adapter.js';
import { startOwnerControl } from './owner-control.js';
import { controlPipe } from './owner-control.js';
import { removeStaleSocket } from './posix-control.js';
import type { EnginePolicy } from '../shared/engines.js';
import { engineNames, engineWriteActions } from '../shared/engines.js';
import type { EngineRouter } from './engine-router.js';
import { engineFailure } from '../shared/engine-error.js';
import { windowsUpdates } from './automatic-update.js';
import { randomUUID } from 'node:crypto';

const {
  token,
  url,
  deviceId,
  deviceLabel,
  mode,
  codexBin,
  allowedRoots,
  networkAccess,
  allowFullAccess,
  allowAnyFileDownload,
} = loadConnectorConfig();
const deviceIdentity = loadOrCreateConnectorDeviceIdentity();
delete process.env.BRIDGE_DEVICE_PRIVATE_KEY;
delete process.env.BRIDGE_CONNECTOR_TOKEN;
const instanceLock = await acquireConnectorInstanceLock();
if (!instanceLock) {
  console.log('Codex Anywhere connector is already running.');
  process.exit(0);
}
const connectorLock = instanceLock;
let engineBin = codexBin;
let windowsSource: WindowsCodexSource | undefined;
if (process.platform === 'win32' && process.env.BRIDGE_OWNER_MODE === '1') {
  const configured = configuredEngineBinary('codex');
  const custom = isAbsolute(configured) ? configured : '';
  windowsSource = windowsCodexSource(process.env.CODEX_BIN, custom);
  if (!process.env.CODEX_BIN) {
    engineBin = custom || await desktopCodexBinary() || await resolveCodexExecutable();
    process.env.CODEX_BIN = engineBin;
  }
}
if(process.env.BRIDGE_OWNER_MODE==='1' && process.platform!=='win32') await removeStaleSocket(controlPipe());
const codex = new CodexAppServer({
  releaseRuntimeAfterTurn: mode === 'desktop',
  bin: engineBin,
  windowsSource,
  allowedRoots,
  networkAccess,
  allowFullAccess,
  modelSettingsPath: connectorSessionModelSettingsPath(deviceId),
});
if (windowsSource) codex.on('startup-status', message => console.warn('[codex startup]', message));
const desktop = mode === 'desktop' ? new CodexDesktopClient({
  messageModelSettingsPath: connectorDesktopMessageModelSettingsPath(deviceId),
}) : null;
const downloads = new DownloadManager({
  allowedRoots: [...(allowedRoots || []), generatedImagesDirectory(), visualizationsDirectory(), UPLOAD_DIRECTORY],
  allowAnyFileDownload,
});
// Opt in per environment; no MCP listener or configuration change on stable installs.
const browser = process.env.BRIDGE_BROWSER_ENDPOINT_FILE
  ? new BrowserSessionBroker(deviceId, (frame) => secureChannels.sendEvent(frame)) : undefined;
const browserEndpoint = browser
  ? await startBrowserEndpoint(browser, process.env.BRIDGE_BROWSER_ENDPOINT_FILE!) : undefined;
const fileUploads = new FileUploadManager();
let engines: EngineRouter | undefined;
let policyRequest = '';
let policyTime = 0;
let advertisedPolicy = '';
let policyTimer: NodeJS.Timeout | undefined;
let policyGeneration = 0;
const ownerMode = process.env.BRIDGE_OWNER_MODE === '1';
if(ownerMode && !process.env.BRIDGE_RELEASE_CHANNEL && process.env.BRIDGE_INSTALL_ROOT){
  try{
    const installed=JSON.parse(readFileSync(resolve(process.env.BRIDGE_INSTALL_ROOT,'connector-release.json'),'utf8'));
    if(installed.channel==='pilot' || installed.channel==='stable')process.env.BRIDGE_RELEASE_CHANNEL=installed.channel;
  }catch{ /* Legacy installations follow their original Windows manifest. */ }
}
function fetchPolicy() {
  if (!ownerMode || !connectorAuthenticated || !socket) return;
  policyRequest = randomUUID();
  safeSend(socket, {type:'relay.engine.policy.get',requestId:policyRequest,target:process.platform+'-'+process.arch});
}
let requestsInFlight = 0;
const handleRequest = createRequestHandler({
  onSessionStatuses: snapshot => secureChannels.broadcastEvent({ type: 'event', event: 'sessions.status', payload: snapshot }),
  browser,
  codex,
  desktop,
  fileUploads,
  attachments: {
    save: saveImageAttachment,
    nativeInput: resolveNativeImageAttachment,
    read: (payload) => readImageAttachment(payload),
  },
  visualizations: { read: readVisualization },
  downloads,
  deviceId,
  deviceLabel,
  mode,
  networkAccess,
  allowFullAccess,
});
const notices=new TaskMonitor(data=>connectorAuthenticated&&safeSend(socket,{type:'relay.notify.event',data}));
const secureChannels = new ConnectorSecureChannels({
  bulkEnabled: ownerMode && process.platform==='win32',
  identity: deviceIdentity,
  deviceId,
  send: (frame) => safeSend(socket, frame),
  handleRequest: async request => {
    const writing = changesConnectorState(request.action) || engineWriteActions.has(request.action);
    const imageChunk = request.action === 'engine.image.read' && request.payload?.offset !== undefined;
    if (writing || imageChunk) updater?.activity();
    if (updater?.belowMinimum && ['turn.start','turn.edit','engine.send','engine.create','engine.fork','session.create'].includes(request.action)) {
      return { type:'response', clientId:request.clientId, requestId:request.requestId, ok:false, error:'connector_update_required' };
    }
    if (inMaintenance() && (writing || imageChunk)) {
      return { type: 'response', clientId: request.clientId, requestId: request.requestId, ok: false, error: 'connector_update_waiting' };
    }
    if (request.action.startsWith('engine.')) {
      const base = {type:'response',clientId:request.clientId,requestId:request.requestId};
      if (!engines || !connectorAuthenticated || Date.now()-policyTime>60000) return {...base,ok:false,error:'engine_unavailable'};
      if (writing || imageChunk) requestsInFlight++;
      try {return {...base,ok:true,data:await engines.handle(String(request.clientId),request.action,request.payload || {})};}
      catch (error) {
        const failure = engineFailure(error, typeof request.payload?.opId === 'string' ? request.payload.opId : undefined);
        return {...base,ok:false,error:failure.code,failure};
      } finally { if (writing || imageChunk) requestsInFlight--; }
    }
    if (ownerMode && process.platform !== 'win32' && request.action !== 'connector.status' && !request.action.startsWith('file.')) {
      return {type:'response',clientId:request.clientId,requestId:request.requestId,ok:false,error:'engine_selection_required'};
    }
    if(ownerMode&&request.action==='notification.current'){
      const thread=String(request.payload?.thread||'');
      const turn=codex.activeTurns.get(thread)?.turnId || await notices.current(thread).catch(()=>'');
      return {type:'response',clientId:request.clientId,requestId:request.requestId,ok:true,data:{turn}};
    }
    if (request.action === 'session.subscribe') {
      const accepted = secureChannels.select(request.clientId || '', String(request.payload?.threadId || ''), Number(request.payload?.selectionEpoch || 0));
      return { type: 'response', clientId: request.clientId, requestId: request.requestId, ok: true, data: { accepted } };
    }
    if (writing) requestsInFlight++;
    try {
      const response=await handleRequest(request);
      if(request.action==='connector.status'&&response.ok&&response.data&&ownerMode&&process.platform==='win32'){
        response.data.taskNotices=true;
      }
      if(request.action==='connector.status' && response.ok && engines?.offered && response.data) {
        let legacyCodex;
        if(process.platform==='win32') {
          const binary=await resolveCodexExecutable(codex.bin);
          const home=process.env.CODEX_HOME || resolve(homedir(),'.codex');
          legacyCodex=Boolean(response.data.desktopOnline || response.data.desktopInputOnline || response.data.codexOnline ||
            (isAbsolute(binary) && existsSync(binary)) || existsSync(resolve(home,'sessions')) || existsSync(resolve(home,'state_5.sqlite')));
        }
        return {...response,data:{...response.data,enginesV1:1,legacyCodex}};
      }
      return response;
    } finally { if (writing) requestsInFlight--; }
  },
});
let policyText = '';
secureChannels.beforeRequest = () => {
  if (allowedRoots === null || !process.env.BRIDGE_CONFIG_FILE) return;
  const text = readFileSync(process.env.BRIDGE_CONFIG_FILE, 'utf8').replace(/^\uFEFF/, '');
  if (text === policyText) return;
  const config = JSON.parse(text);
  if (!Array.isArray(config.allowedRoots) || !config.allowedRoots.every((root: unknown) => typeof root === 'string')) throw Error('invalid_directory_policy');
  const roots = config.allowedRoots.map((root: string) => resolve(root));
  codex.allowedRoots = roots;
  downloads.allowedRoots = [...roots, generatedImagesDirectory(), visualizationsDirectory(), UPLOAD_DIRECTORY];
  secureChannels.invalidateResults();
  policyText = text;
};

let socket: WebSocket | undefined;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let stopped = false;
let connectorAuthenticated = false;
let needsLogin = false;
let manualMaintenance = false;
function inMaintenance(): boolean { return manualMaintenance || !!updater?.preparing; }
let releaseRequest: { id: string; resolve: (value: unknown) => void; reject: (error: Error) => void } | null = null;
function isBusy(){return !!engines?.busy() || codex.activeTurns.size > 0 || requestsInFlight > 0 || fileUploads.hasActiveTransfers() || [...downloads.sessions.values()].some(session => session.busy || !session.completed && session.expiresAt > Date.now());}
const updater=ownerMode ? windowsUpdates(()=>isBusy() || manualMaintenance, data=>{
  if(connectorAuthenticated) safeSend(socket,{type:'relay.update.status',data});
}) : undefined;
const ownerControl = process.env.BRIDGE_OWNER_MODE === '1' ? startOwnerControl(async command => {
  const busy = isBusy();
  if(updater && /^mode (auto|notify|manual)$/.test(command)){
    updater.changeMode(command.slice(5) as import('../shared/update-policy.js').UpdateMode);
    return updater.report;
  }
  if (command.startsWith('authorize-install ')) {
    const [, hash, attempt] = command.split(' ');
    return { ready: updater?.authorize(hash, attempt) === true };
  }
  if (command === 'reconnect') {
    if (!connectorAuthenticated) {
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      reconnectAttempt = 0;
      if (socket) socket.terminate(); else connect();
    }
    return {};
  }
  if (command === 'status' || command === 'display-status') {
    const version = process.env.BRIDGE_INSTALL_VERSION || 'source';
    const desktopReady = command === 'display-status' && connectorAuthenticated
      ? !codex.startupFailed && (await desktop?.getCapabilities())?.inputAvailable === true : undefined;
    const tools = command === 'display-status' && connectorAuthenticated && engines?.offered ? await engines.localTools() : undefined;
    return { busy, connected: connectorAuthenticated, needsLogin, desktopReady, appServerState: codex.appServerState, codexStartupFailed: codex.startupFailed, tools, maintenance:inMaintenance(), version, update:updater?.report, installRoot: process.env.BRIDGE_INSTALL_ROOT || null };
  }
  if (command === 'refresh-tools') { engines?.refreshTools(); return {}; }
  // Untagged commands belong to manual installs, uninstall and POSIX only.
  if (command === 'resume') { manualMaintenance = false; return { maintenance: inMaintenance() }; }
  const [operation, attempt] = command.split(' ');
  if (operation === 'prepare') {
    if (attempt ? !updater?.mayPrepare(attempt) : busy || updater?.installing || manualMaintenance)
      throw Error('任务正在运行，请稍后更新。');
    if (!attempt) manualMaintenance = true;
    return { ready: true };
  }
  if (operation === 'stop') {
    if (attempt && updater) updater.confirmStop(attempt);
    else if (attempt || !manualMaintenance || busy || updater?.installing) throw Error('任务正在运行，请稍后更新。');
    setTimeout(() => void shutdown(), 100);
    return { stopping: true };
  }
  if (command === 'release') {
    if (releaseRequest || socket?.readyState !== WebSocket.OPEN) throw Error('请先连接 Fribench');
    return new Promise((resolveResult, reject) => { const id = String(Date.now()); releaseRequest = { id, resolve: resolveResult, reject }; safeSend(socket, { type: 'relay.release.grant', requestId: id, ...(process.env.BRIDGE_RELEASE_CHANNEL && {target:process.platform+'-'+process.arch,channel:process.env.BRIDGE_RELEASE_CHANNEL}) }); setTimeout(() => { if (releaseRequest?.id === id) { releaseRequest = null; reject(Error('更新查询超时')); } }, 10000).unref(); });
  }
  throw Error('unsupported_control');
}) : null;
codex.on('turn-event', (message) => {
  if(ownerMode && process.platform!=='win32')return;
  if(message.event==='turn.ended'&&message.payload?.turnId){
    const {threadId,turnId,reason}=message.payload;
    void notices.ended({thread:threadId,turn:turnId,status:reason,at:Date.now()});
  }
  const frame = { type: 'event', ...message };
  secureChannels.sendEvent(frame);
  secureChannels.sendThreadEvent(frame);
});
// Project only operational state; raw Desktop snapshots can contain private context.
const desktopUpdates = new Map<string, NodeJS.Timeout>();
const desktopSummaries = new Map<string, ReturnType<typeof desktopSummary>>();
const desktopPending = new Map<string, { state: Record<string, any>; owner: string }>();
desktop?.userInput.state.on('changed', (threadId: string, state: Record<string, any>, owner: string) => {
  desktopPending.set(threadId, { state, owner });
  if (desktopUpdates.has(threadId)) return;
  const timer = setTimeout(() => {
    desktopUpdates.delete(threadId);
    const latest = desktopPending.get(threadId);
    desktopPending.delete(threadId);
    if (!latest) return;
    const summary = desktopSummary(latest.state, latest.owner);
    if (JSON.stringify(summary) === JSON.stringify(desktopSummaries.get(threadId))) return;
    desktopSummaries.set(threadId, summary);
    secureChannels.broadcastEvent({ type: 'event', event: 'desktop.state', payload: summary });
  }, 100);
  timer.unref(); desktopUpdates.set(threadId, timer);
});
desktop?.userInput.state.on('invalidated', (threadId: string) => {
  clearTimeout(desktopUpdates.get(threadId)); desktopUpdates.delete(threadId);
  desktopSummaries.delete(threadId);
  desktopPending.delete(threadId);
  secureChannels.broadcastEvent({ type: 'event', event: 'desktop.state', payload: { threadId, status: 'unknown', canStop: false, turnId: null } });
});

function connect() {
  if (stopped) return;
  const current = new WebSocket(url, {
    maxPayload: MAX_FRAME_BYTES, perMessageDeflate: false, handshakeTimeout: 15_000,
  });
  socket = current;
  monitorConnectorSocket(current, {
    onTimeout: () => console.log('Connector relay connection became stale; reconnecting.'),
  });
  current.on('message', async (data,binary) => {
    if (socket !== current || stopped) return;
    if(binary){
      if(connectorAuthenticated&&Buffer.isBuffer(data)){
        try{const {route,body}=unpack(data);secureChannels.binary(route,body);}catch{}
      }
      return;
    }
    let message;
    try { message = parseFrame(data); } catch { return; }
    if(message.type==='relay.engine.policy.result' && connectorAuthenticated && policyRequest && message.requestId===policyRequest) {
      const value=message.data as EnginePolicy;
      policyRequest='';
      if(!/^[0-9a-f]{64}$/.test(value?.binding) || !engineNames.every(e=>['off','enabled','draining'].includes(value.modes?.[e])))return;
      const generation=++policyGeneration;
      if(engines && engines.binding!==value.binding){engines.close();engines=undefined;}
      if(!engines && engineNames.some(e=>value.modes[e]!=='off' && !(e==='codex' && process.platform==='win32'))){
        try {
          const {EngineRouter}=await import('./engine-router.js');
          if(socket!==current || generation!==policyGeneration)return;
          engines=new EngineRouter(value,deviceId,codex,frame=>frame.event==='engine.inventory.changed' ? secureChannels.broadcastEvent(frame) : secureChannels.sendEvent(frame));
        } catch { return; }
      }
      engines?.setPolicy(value);
      policyTime=Date.now();
      const nextPolicy = engines?.offered ? JSON.stringify([value.binding,...engineNames.map(e => value.modes[e])]) : '';
      if (nextPolicy !== advertisedPolicy) {
        advertisedPolicy = nextPolicy;
        secureChannels.broadcastEvent({type:'event',event:'engine.policy.changed',payload:{}});
      }
      return;
    }
    if(message.type==='relay.update.command' && connectorAuthenticated && updater){
      updater.command(message.policy,message.action);
      return;
    }
    const pendingRelease = releaseRequest;
    if (message.type === 'relay.release.result' && pendingRelease && pendingRelease.id === message.requestId) { releaseRequest = null; if(message.error)pendingRelease.reject(Error('当前平台暂无可用更新'));else pendingRelease.resolve(message.data); return; }
    if (message.type === 'auth.challenge') {
      try {
        const protocol = requireCurrentProtocol(message.protocol, process.env.BRIDGE_OWNER_MODE === '1');
        const proof = process.env.BRIDGE_OWNER_MODE === '1' ? 'codex-anywhere-approved-device-v1' : createConnectorAuthProof(token, String(message.challenge || ''), deviceId);
        const device = createDeviceAuthProof(deviceIdentity, {
          challenge: String(message.challenge || ''),
          role: 'connector',
          routeDeviceId: deviceId,
          authProof: proof,
        }, deviceLabel);
        safeSend(current, {
          type: process.env.BRIDGE_OWNER_MODE === '1' ? 'auth.device' : 'auth.connector', role: 'connector', proof, deviceId, device, protocol,
        });
      } catch {
        current.close(4003, 'invalid authentication challenge');
      }
      return;
    }
    if (message.type === 'auth.pairing') {
      console.log('Connector device approval required. Approve the pending connector from the relay host.');
      return;
    }
    if(connectorAuthenticated&&ownerMode&&message.type==='relay.notify.config'){
      notices.configure(message.config);return;
    }
    if (message.type === 'auth.ok') {
      needsLogin = false;
      connectorAuthenticated = true;
      reconnectAttempt = 0;
      if(updater) safeSend(current,{type:'relay.update.hello',data:updater.report});
      if(ownerMode&&process.platform==='win32'&&message.notices===1)safeSend(current,{type:'relay.notify.hello'});
      if(ownerMode){fetchPolicy();clearInterval(policyTimer);policyTimer=setInterval(fetchPolicy,30000);policyTimer.unref();}
      return;
    }
    if (message.type==='client.disconnected') engines?.disconnect(String(message.clientId));
    if (await secureChannels.handle(message)) return;
  });
  current.on('close', (code, reason) => {
    if (socket !== current) return;
    notices.close();
    if (code === 4409) console.error(`Connector route rejected (${deviceId}): ${reason.toString()}. Use a unique device ID and approve its registration.`);
    policyTime=0;policyGeneration++;clearInterval(policyTimer);engines?.disconnect();
    if ([4401, 4403, 4407].includes(code)) {needsLogin = true; engines?.close();engines=undefined;}
    socket = undefined;
    connectorAuthenticated = false;
    updater?.offline();
    scheduleReconnect();
  });
  current.on('error', () => { current.terminate(); });
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  browser?.clear();
  secureChannels.clear();
  const delay = Math.min(30_000, 1_000 * (2 ** reconnectAttempt)) + Math.floor(Math.random() * 500);
  reconnectAttempt += 1;
  reconnectTimer = scheduleReferencedRetry(() => {
    reconnectTimer = undefined;
    connect();
  }, delay);
}

async function shutdown() {
  clearInterval(policyTimer);engines?.close();
  ownerControl?.close();
  stopped = true;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  await browserEndpoint?.close();
  secureChannels.clear();
  socket?.close(1000, 'connector shutdown');
  desktop?.close();
  await downloads.closeAll();
  await codex.close();
  await connectorLock.close();
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
console.log(`Connecting ${deviceLabel} (${deviceId}, ${mode}) to ${new URL(url).origin}`);
connect();
