import { randomBytes } from 'node:crypto';
import { transferSample, type TransferSample } from '../shared/transfer-sample.js';

// An admin can poll connected tabs. A ticket is valid once on that same
// authenticated socket. No background polling, device history or disk writes.
export class NetworkSampler<T extends object> {
  private pending = new WeakMap<
    T,
    { challenge: string; finish: (value?: { route: string; data: TransferSample }) => void }
  >();
  private next = 0;
  async read(clients: T[], send: (client: T, challenge: string) => void) {
    if (Date.now() < this.next) throw Object.assign(Error('sample_busy'), { status: 429 });
    this.next = Date.now() + 3000;
    return Promise.all(
      clients.slice(0, 128).map(
        (client) =>
          new Promise<{ client: T; route: string; data: TransferSample } | undefined>((resolve) => {
            const challenge = randomBytes(16).toString('hex');
            const timer = setTimeout(() => finish(), 1200);
            const finish = (value?: { route: string; data: TransferSample }) => {
              this.pending.delete(client);
              clearTimeout(timer);
              resolve(value ? { ...value, client } : undefined);
            };
            this.pending.set(client, { challenge, finish });
            try {
              send(client, challenge);
            } catch {
              finish();
            }
          }),
      ),
    );
  }
  receive(client: T, msg: { challenge?: unknown; route?: unknown; data?: unknown }) {
    const q = this.pending.get(client);
    if (!q || q.challenge !== msg.challenge) return;
    const data = transferSample(msg.data);
    if (!data || typeof msg.route !== 'string' || msg.route.length > 128) return q.finish();
    q.finish({ route: msg.route, data });
  }
}
