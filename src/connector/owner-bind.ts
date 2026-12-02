import { ownerCommand } from "./owner-control.js";
import { createServer } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import {
  createDeviceIdentity,
  signDevicePayload,
} from "../shared/device-auth.js";

const identity = createDeviceIdentity(process.env.BRIDGE_DEVICE_PRIVATE_KEY);
delete process.env.BRIDGE_DEVICE_PRIVATE_KEY;
delete process.env.BRIDGE_CONNECTOR_TOKEN;
const origin = process.env.BRIDGE_OWNER_ORIGIN || "https://codex.fribench.cn";
const routeId = process.env.BRIDGE_DEVICE_ID!;
const label = process.env.BRIDGE_DEVICE_LABEL || routeId;
const state = randomBytes(32).toString("base64url");
const verifier = randomBytes(32).toString("base64url");
const challenge = createHash("sha256").update(verifier).digest("base64url");
const post = async (path: string, body: unknown) => {
  const response = await fetch(origin + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: unknown } | null;
    const reason = body?.error === "intent_expired" ? "bind_expired"
      : response.status === 401 || response.status === 403 ? "bind_account_denied"
      : "bind_service_unavailable";
    throw Error(reason);
  }
  return response.json() as Promise<any>;
};
let intentId = "",
  nonce = "";
let completing = false;
const server = createServer(async (request, response) => {
  const url = new URL(request.url || "/", "http://127.0.0.1");
  if (
    completing ||
    request.method !== "GET" ||
    url.pathname !== "/fribench/callback" ||
    url.searchParams.get("state") !== state
  ) {
    response.writeHead(400);
    response.end("Invalid callback");
    return;
  }
  completing = true;
  try {
    const code = url.searchParams.get("code") || "";
    const signature = signDevicePayload(
      identity,
      JSON.stringify([
        "pc-finish-v1",
        intentId,
        nonce,
        routeId,
        createHash("sha256").update(code).digest("hex"),
      ]),
    );
    await post("/api/pc/intents/" + intentId + "/finish", {
      code,
      verifier,
      signature,
    });
    response.writeHead(200, {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end("电脑已连接，可以关闭此页面。");
    void ownerCommand("reconnect").catch(() => {});
    console.log("BOUND");
    server.close();
    clearTimeout(timer);
  } catch (error) {
    response.writeHead(503, { "content-type": "text/plain; charset=utf-8" });
    response.end("连接未完成。请回到电脑客户端重新登录。");
    failure(error);
  }
});
const timer = setTimeout(() => {
  failure(new Error("bind_expired"));
}, 300000);
function failure(error: unknown) {
  server.close();
  clearTimeout(timer);
  process.exitCode = 1;
  console.error(error instanceof Error && /^bind_[a-z_]+$/.test(error.message) ? error.message : "bind_service_unavailable");
}
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
if (!address || typeof address === "string")
  throw Error("Loopback unavailable");
const redirectUri = `http://127.0.0.1:${address.port}/fribench/callback`;
const signature = signDevicePayload(
  identity,
  JSON.stringify([
    "pc-intent-v1",
    origin,
    routeId,
    identity.publicKey,
    label,
    state,
    challenge,
    redirectUri,
  ]),
);
try {
  const intent = await post("/api/pc/intents", {
    routeId,
    label,
    keyId: identity.id,
    publicKey: identity.publicKey,
    state,
    challenge,
    redirectUri,
    signature,
  });
  intentId = intent.intentId;
  nonce = intent.nonce;
  console.log("请在系统浏览器中确认连接。");
  if(new URL(intent.url).origin!==origin)throw Error("登录网址来源不正确");
  if(process.platform==='linux' && (process.argv.includes('--no-browser') || (!process.env.DISPLAY && !process.env.WAYLAND_DISPLAY))){
    console.log('请在有浏览器的电脑建立 SSH 端口转发，再于同一台电脑打开确认网址。');
    console.log('ssh -N -L '+address.port+':127.0.0.1:'+address.port+' 用户@此Linux主机');
    console.log(intent.url);
  }else{
    const windows=process.platform==='win32';
    const child=spawn(windows?'rundll32.exe':process.platform==='darwin'?'/usr/bin/open':'xdg-open',
      windows?['url.dll,FileProtocolHandler',intent.url]:[intent.url],{windowsHide:true,stdio:'ignore'});
    child.once('error', () => failure(new Error("bind_browser_failed")));
    child.once('exit', code => { if (code && !completing) failure(new Error("bind_browser_failed")); });
    child.unref();
  }
} catch (error) {
  failure(error);
}
