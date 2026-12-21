import type { DeviceAuthProof } from '../../src/shared/device-auth';

// Use the existing authenticated browser session. The signed proof is valid
// only for this socket's random challenge. No login credential reaches JS.
export async function confirmBrowserSession(account: string, challenge: string, device: DeviceAuthProof) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7500);
  const options = { cache: 'no-store' as const, credentials: 'same-origin' as const, signal: controller.signal };
  try {
    const access = await fetch('/api/access', options);
    if (!access.ok) return access.status === 401 ? 4401 : access.status === 403 ? 4403 : 4005;
    const profile = await access.json();
    if (!profile.csrf || profile.accountKey !== account) return 4401;
    const result = await fetch('/api/devices/browser-session', {
      ...options,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Codex-Account': account },
      body: JSON.stringify({ challenge, device, csrf: profile.csrf }),
    });
    if (result.ok) return 0;
    if (result.status === 403) {
      const detail = await result.json().catch(() => ({}));
      return detail.error === 'browser_identity_changed' || detail.error === 'device_proof_invalid' ? 4407 : 4403;
    }
    return result.status === 401 || result.status === 409 ? 4401 : 4005;
  } catch {
    return 4005;
  } finally {
    clearTimeout(timer);
  }
}
