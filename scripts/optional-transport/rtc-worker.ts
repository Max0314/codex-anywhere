import { parentPort as port } from 'node:worker_threads';
import { RTCPeerConnection } from 'werift';
import { PacketStream, iceServers, dataOnly } from '../../src/shared/rtc-path';
let pc: RTCPeerConnection | undefined;
let stream: PacketStream | undefined;
function failed() {
  port!.postMessage('failed');
}
port!.on('message', async (data) => {
  try {
    if (data instanceof Uint8Array) {
      if (!stream?.send(data)) failed();
      return;
    }
    if (pc || !dataOnly(data.offer)) return failed();
    const next = (pc = new RTCPeerConnection({
      iceServers,
      iceUseDefaultStunServer: false,
      iceUseIpv6: true,
      iceUseIpv4: true,
      iceStunGatherTimeout: 1800,
    }));
    next.onconnectionstatechange = () => {
      if (['closed', 'failed', 'disconnected'].includes(next.connectionState)) failed();
    };
    next.ondatachannel = ({ channel }: any) => {
      if (stream || channel.label !== 'files-v1' || !channel.ordered) return failed();
      stream = new PacketStream(channel, (b) => port!.postMessage(b, [b.buffer as ArrayBuffer]), failed);
      const opened = () => port!.postMessage('ready');
      if (channel.readyState === 'open') opened();
      else channel.onopen = opened;
    };
    await next.setRemoteDescription({ type: 'offer', sdp: data.offer });
    await next.setLocalDescription(await next.createAnswer());
    port!.postMessage({ answer: next.localDescription?.sdp, id: data.id });
  } catch {
    failed();
  }
});
