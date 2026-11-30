// Drive the installed, non-graphical login command against a disposable loopback identity service.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { join } from "node:path";
import { homedir } from "node:os";
import { verifyDevicePayload } from "../src/shared/device-auth.ts";

if (process.platform !== "linux" || process.env.GITHUB_ACTIONS !== "true") throw Error("Use a disposable Linux runner");
const intentId = randomUUID(), nonce = randomUUID(), code = randomUUID();
let intent, failure, finished = false;
const server = createServer(async (req, res) => {
  try {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const data = JSON.parse(raw);
    if (req.url === "/api/pc/intents") {
      intent = data;
      assert(verifyDevicePayload({ id:data.keyId, publicKey:data.publicKey }, data.signature, JSON.stringify([
        "pc-intent-v1", origin, data.routeId, data.publicKey, data.label, data.state, data.challenge, data.redirectUri,
      ])));
      res.end(JSON.stringify({ intentId, nonce, url: origin + "/confirm" }));
    } else {
      assert.equal(req.url, "/api/pc/intents/" + intentId + "/finish");
      assert.equal(data.code, code);
      assert.equal(createHash("sha256").update(data.verifier).digest("base64url"), intent.challenge);
      assert(verifyDevicePayload({ id:intent.keyId, publicKey:intent.publicKey }, data.signature, JSON.stringify([
        "pc-finish-v1", intentId, nonce, intent.routeId, createHash("sha256").update(code).digest("hex"),
      ])));
      finished = true; res.end("{}");
    }
  } catch (error) { failure=error; res.writeHead(400).end("{}"); }
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const origin = "http://127.0.0.1:" + server.address().port;
const child = spawn(join(homedir(), ".local/bin/fribench-connector"), ["login", "--no-browser"], {
  env:{ ...process.env, BRIDGE_OWNER_ORIGIN:origin }, stdio:["ignore","pipe","pipe"],
});
const ended = once(child, "close");
let timer;
try {
  let output = "";
  await new Promise((ok,fail) => {
    child.stdout.on("data", data => {
      output += data.toString();
      if (output.includes(origin + "/confirm")) ok();
    });
    ended.then(() => fail(failure || Error("Login command ended before printing the confirmation URL")), fail);
    timer=setTimeout(() => fail(Error("The installed CLI did not offer headless login in time")),15000);
  });
  const callback = new URL(intent.redirectUri);
  assert.equal(callback.hostname,"127.0.0.1");
  assert(output.includes("ssh -N -L " + callback.port + ":127.0.0.1:" + callback.port));
  callback.searchParams.set("code",code); callback.searchParams.set("state","wrong-state");
  assert.equal((await fetch(callback,{ signal:AbortSignal.timeout(5000) })).status,400);
  callback.searchParams.set("state",intent.state);
  assert.equal((await fetch(callback,{ signal:AbortSignal.timeout(5000) })).status,200);
  assert.equal((await ended)[0],0);
  assert(finished); if(failure) throw failure;
  console.log("Installed no-browser login, state validation, PKCE and device proof passed");
} finally {
  clearTimeout(timer); if(child.exitCode===null) child.kill();
  server.closeAllConnections(); server.close();
}
