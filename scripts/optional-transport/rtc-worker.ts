import { parentPort as port } from 'node:worker_threads';
import { RTCPeerConnection } from 'werift';
import {
  PacketStream,
  iceServers,
  retryServers,
  candidateQueue,
  sendCandidates,
  dataOnly,
} from '../../src/shared/rtc-path';
let pc: RTCPeerConnection | undefined;
let stream: PacketStream | undefined;
let candidates: ReturnType<typeof candidateQueue> | undefined;
let grace: ReturnType<typeof setTimeout> | undefined;
function failed() {
  port!.postMessage('failed');
}
port!.on('message', async (data) => {
  try {
    if (data instanceof Uint8Array) {
      if (!stream?.send(data)) failed();
      return;
    }
    if (data?.candidate) return candidates?.push(data.candidate);
    if (pc || !dataOnly(data?.offer)) return failed();
    const incremental = data.trickle === 1;
    const next = (pc = new RTCPeerConnection({
      iceServers: data.backup ? retryServers : iceServers,
      iceGatheringCompletion: incremental ? 'standard' : 'blocking',
      iceUseDefaultStunServer: false,
      iceUseIpv6: true,
      iceUseIpv4: true,
      iceStunGatherTimeout: 1800,
    }));
    if (incremental) {
      candidates = candidateQueue(next);
      sendCandidates(next, (candidate) => port!.postMessage({ candidate, id: data.id }));
    }
    next.onconnectionstatechange = () => {
      clearTimeout(grace);
      if (next.connectionState === 'disconnected') grace = setTimeout(failed, 1200);
      if (['closed', 'failed'].includes(next.connectionState)) failed();
    };
    next.ondatachannel = ({ channel }: any) => {
      if (stream || channel.label !== 'files-v1' || !channel.ordered) return failed();
      stream = new PacketStream(channel, (b) => port!.postMessage(b, [b.buffer as ArrayBuffer]), failed);
      const opened = () => port!.postMessage('ready');
      if (channel.readyState === 'open') opened();
      else channel.onopen = opened;
    };
    await next.setRemoteDescription({ type: 'offer', sdp: data.offer });
    candidates?.flush();
    await next.setLocalDescription(await next.createAnswer());
    port!.postMessage({ answer: next.localDescription?.sdp, id: data.id });
  } catch {
    failed();
  }
});
