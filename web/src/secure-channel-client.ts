import type { DeviceIdentity } from '../../src/shared/device-auth';
import type { FrameSendOptions } from './websocket-send';
import { BulkLink, bulkActions, wire } from '../../src/shared/bulk-link';
import { createBrowserPath } from '../../src/shared/rtc-path';
import {
  SecureChannelCodec,
  createSecureChannelEphemeralKeyPair,
  createSecureChannelOffer,
  deriveSecureChannelKeys,
  signSecureChannelTranscript,
  verifySecureChannelAcceptance,
  type SecureChannelAcceptance,
  type SecureChannelEnvelope,
  type SecureChannelEphemeralKeyPair,
  type SecureChannelOffer,
} from '../../src/shared/secure-channel';

import {NetworkMeter} from './network-meter';
type JsonObject = Record<string, any>;

export class BrowserSecureChannel {
  private readonly identity: DeviceIdentity;
  private readonly routeDeviceId: string;
  private readonly send: (frame: JsonObject, options?: FrameSendOptions) => boolean;
  private readonly onFrame: (frame: JsonObject) => void;
  private readonly onReady: () => void;
  private readonly onError: () => void;
  private offer: SecureChannelOffer | null = null;
  private ephemeral: SecureChannelEphemeralKeyPair | null = null;
  private codec: SecureChannelCodec | null = null;
  private ready = false;
  private bulk?: BulkLink;
  readonly meter=new NetworkMeter();
  warmTransfer(){this.bulk?.direct?.warm();}
  preferTransfer(ms: number, signal: AbortSignal) {
    return this.bulk?.direct?.prefer?.(ms, signal);
  }
  directReady() { return !!this.bulk?.direct?.ready?.(); }
  sample(){
    const data=this.meter.snapshot(this.bulk?.counts.fallback||0);
    return {route:this.routeDeviceId,data};
  }
  private preheat?: ReturnType<typeof setTimeout>;
  private networkType?: string;
  private resetNetwork = (event: Event) => {
    if (document.visibilityState === 'hidden') return;
    const type = (navigator as any).connection?.type;
    const force = event.type === 'online' || (!!type && type !== this.networkType);
    this.networkType = type;
    // Chromium also fires change for fluctuating RTT/downlink estimates.
    if (event.type === 'change' && !force) return;
    this.bulk?.direct?.changed?.(force);
  };
  binary(route:string,body:Uint8Array) {
    if (route===this.routeDeviceId) this.bulk?.receive(body);
  }
  private handshakeTimer?: ReturnType<typeof setTimeout>;

  constructor({
    identity,
    routeDeviceId,
    send,
    onFrame,
    onReady = () => {},
    onError = () => {},
  }: {
    identity: DeviceIdentity;
    routeDeviceId: string;
    send: (frame: JsonObject, options?: FrameSendOptions) => boolean;
    onFrame: (frame: JsonObject) => void;
    onReady?: () => void;
    onError?: () => void;
  }) {
    this.identity = identity;
    this.routeDeviceId = routeDeviceId;
    this.meter.scope(identity.id, routeDeviceId);
    this.send = send;
    this.onFrame = frame=>{this.meter.response(frame);onFrame(frame);};
    this.onReady = onReady;
    this.onError = onError;
  }

  start() {
    this.clear();
    this.meter.opening();
    this.ephemeral = createSecureChannelEphemeralKeyPair();
    this.offer = createSecureChannelOffer({
      identity: this.identity,
      routeDeviceId: this.routeDeviceId,
      ephemeralPublicKey: this.ephemeral.publicKey,
    });
    // A Connector may restart between offer and ready while the relay
    // keeps answering browser heartbeats. A pong cannot complete this step.
    this.handshakeTimer = setTimeout(() => this.fail(), 15_000);
    if (!this.send({
      type: 'channel.offer', deviceId: this.routeDeviceId, offer: this.offer,
    })) {
      this.fail();
      return false;
    }
    return true;
  }

  handle(frame: JsonObject) {
    if (frame.deviceId && frame.deviceId !== this.routeDeviceId) return true;
    if (frame.type === 'channel.accept') {
      if (frame.accept?.transcript?.channelId !== this.offer?.channelId) return true;
      this.accept(frame.accept as SecureChannelAcceptance);
      return true;
    }
    if (frame.type === 'channel.ready') {
      if (this.codec && frame.channelId === this.codec.channelId) {
        clearTimeout(this.handshakeTimer);
        this.handshakeTimer = undefined;
        if (this.ready) return true;
        this.ready = true;
        if (frame.bulk===1) {
          this.meter.binaryEnabled=true;
          const codec=this.codec;
          const link=this.bulk=new BulkLink(
            data=>this.send({type:'secure',deviceId:this.routeDeviceId,envelope:codec.seal(data)}),
            body=>this.send(wire(this.routeDeviceId,body)),this.onFrame,()=>this.fail());
          if(frame.direct!==false && typeof RTCPeerConnection!=='undefined' && typeof globalThis.crypto?.randomUUID==='function')
            link.direct=createBrowserPath(link,RTCPeerConnection,path=>this.meter.selected(path),
              (event,ms)=>this.meter.pathEvent(event, ms));
          link.onBody=(length,direct,retries,frame)=>this.meter.decoded(frame,length,direct,retries);
          link.onSent=(length,direct)=>this.meter.body(length,direct);
          if(link.direct){
            this.networkType=(navigator as any).connection?.type;
            window.addEventListener('online',this.resetNetwork);
            document.addEventListener('visibilitychange',this.resetNetwork);
            (navigator as any).connection?.addEventListener('change',this.resetNetwork);
            const warmWhenIdle = () => {
              if(this.bulk===link && document.visibilityState==='visible' && navigator.onLine !== false &&
                  !(navigator as any).connection?.saveData) link.direct?.preheat?.();
            };
            this.preheat = setTimeout(() => {
              if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(warmWhenIdle, {timeout: 1500});
              else warmWhenIdle();
            }, 900);
          } else if (frame.direct !== false) this.meter.pathEvent('unsupported');
          link.receiveHistory = !!link.direct;
          if(!this.sendFrame({type:'bulk.hello',direct:!!link.direct,trickle:1,...(link.direct && {history:1})})) {this.fail();return true;}
        }
        this.meter.ready();
        this.onReady();
      } else if (frame.channelId === this.activeChannelId()) {
        this.fail();
      }
      return true;
    }
    if (frame.type === 'channel.error') {
      if (frame.channelId && frame.channelId !== this.activeChannelId()) return true;
      this.fail();
      return true;
    }
    if (frame.type === 'secure') {
      if (frame.envelope?.channelId && frame.envelope.channelId !== this.activeChannelId()) return true;
      try {
        if (!this.ready || !this.codec) throw new Error('secure_channel_not_ready');
        const data=this.codec.open(frame.envelope as SecureChannelEnvelope);
        if(this.bulk)this.bulk.accept(data);
        else this.onFrame(data);
      } catch {
        this.fail();
      }
      return true;
    }
    return false;
  }

  sendFrame(frame: JsonObject, options?: FrameSendOptions) {
    if (!this.ready || !this.codec || options?.signal.aborted) return false;
    try {
      if(frame.type==='request')this.meter.request(frame);
      if (this.bulk && ['file.upload.chunk','attachment.upload'].includes(frame.action) && this.bulk.send(frame)) return true;
      const sent = this.send({
        type: 'secure', deviceId: this.routeDeviceId, envelope: this.codec.seal(frame),
      }, options);
      // The first PeerConnection constructor may block on some platforms.
      // Let file authorization start before cold ICE setup.
      if (sent && this.bulk && (bulkActions.has(frame.action) || frame.action === 'file.download.open' || frame.action === 'file.upload.begin'))
        this.bulk.direct?.warm();
      return sent;
    } catch {
      this.fail();
      return false;
    }
  }

  isReady() {
    return this.ready;
  }

  clear() {
    clearTimeout(this.handshakeTimer);
    this.handshakeTimer = undefined;
    this.ready = false;
    clearTimeout(this.preheat);
    if(this.bulk?.direct){
      document.removeEventListener('visibilitychange',this.resetNetwork);
      window.removeEventListener('online',this.resetNetwork);
      (navigator as any).connection?.removeEventListener('change',this.resetNetwork);
    }
    this.bulk?.close();
    this.bulk=undefined;
    this.codec?.destroy();
    this.codec = null;
    this.offer = null;
    this.ephemeral?.secretKey.fill(0);
    this.ephemeral = null;
  }

  private activeChannelId() {
    return this.codec?.channelId || this.offer?.channelId || '';
  }

  private accept(acceptance: SecureChannelAcceptance) {
    if (!this.offer || !this.ephemeral
      || !verifySecureChannelAcceptance(acceptance, this.offer)) {
      this.fail();
      return;
    }
    try {
      const keys = deriveSecureChannelKeys({
        side: 'initiator',
        localSecretKey: this.ephemeral.secretKey,
        peerEphemeralPublicKey: acceptance.transcript.responder.ephemeralPublicKey,
        transcript: acceptance.transcript,
      });
      this.ephemeral.secretKey.fill(0);
      this.ephemeral = null;
      this.codec = new SecureChannelCodec({
        channelId: acceptance.transcript.channelId,
        side: 'initiator',
        keys,
      });
      keys.sendKey.fill(0);
      keys.receiveKey.fill(0);
      const signature = signSecureChannelTranscript(this.identity, acceptance.transcript);
      if (!this.send({
        type: 'channel.confirm', deviceId: this.routeDeviceId,
        channelId: acceptance.transcript.channelId, signature,
      })) this.fail();
    } catch {
      this.fail();
    }
  }

  private fail() {
    this.clear();
    this.onError();
  }
}
