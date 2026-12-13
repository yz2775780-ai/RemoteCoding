import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { createRequire } from "node:module";
import { generateKeyPairSync, randomUUID, randomBytes } from "node:crypto";
import { createMobileChannels } from "../../phodex-bridge/src/mobile-channels.js";
import { createCommunity } from "../../relay/community.js";
import { createRelayServer } from "../../relay/server.js";
import { beginHandshake, createIdentity, resolvePairing } from "../secure-transport.mjs";
import { communityAddress, relayAddress } from "../../local/runtime.mjs";
const WS = createRequire(new URL("../../relay/package.json", import.meta.url))("ws");
const origin = "https://relay.example";
const relay = communityAddress(origin);

test("official relay is optional and retains its namespace", () => {
  assert.equal(communityAddress(), "");
  assert.throws(() => communityAddress("http://relay.example"));
  assert.equal(relayAddress(relay), "wss://relay.example/community/relay");
  assert.equal(relayAddress("wss://relay.example/relay"), "wss://relay.example/relay");
});

test("community relay separates encrypted peers and verifies reconnect", { timeout:12000 }, async t => {
  const {server} = createRelayServer({communityOrigin:origin});
  server.listen(0, "127.0.0.1");
  await once(server,"listening");
  const base = "127.0.0.1:" + server.address().port;
  const connections = [];
  t.after(() => {
    for (const conn of connections) conn.terminate();
    server.close();
  });
  async function connect(path, headers) {
    const conn = new WS("ws://" + base + "/relay/" + path, {headers});
    connections.push(conn);
    await once(conn, "open");
    return conn;
  }
  const fetchLocal = fetch;
  t.mock.method(globalThis,"fetch", (url, init) => {
    assert.equal(url.pathname, "/community/relay/v1/trusted/session/resolve");
    return fetchLocal("http://" + base + "/relay/v1/trusted/session/resolve",
      {...init, headers:{ ...init.headers, origin }});
  });
  globalThis.location = new URL(origin);
  t.after(() => { delete globalThis.location; });
  async function pair() {
    const key = generateKeyPairSync("ed25519").privateKey.export({format:"jwk"});
    const sessionId = randomUUID();
    const received = [];
    let state = {
      macDeviceId:randomUUID(), trustedPhones:{},
      macIdentityPrivateKey:Buffer.from(key.d,"base64url").toString("base64"),
      macIdentityPublicKey:Buffer.from(key.x,"base64url").toString("base64"),
    };
    const host = await connect(sessionId, {"x-role":"mac","x-remodex-handoff":"1",
      "x-mac-device-id":state.macDeviceId, "x-mac-identity-public-key":state.macIdentityPublicKey});
    const bridge = createMobileChannels({
      sessionId, relayUrl:relay, persistTrustedPhone:false, deviceState:state, getDeviceState:()=>state,
      onTrustedPhoneUpdate(next) {
        state = next;
        const {macDeviceId, macIdentityPublicKey, trustedPhones} = state;
        host.send(JSON.stringify({kind:"relayMacRegistration",registration:{macDeviceId,macIdentityPublicKey,trustedPhones}}));
      },
    });
    const pairing = bridge.createPairingPayload();
    bridge.bindLiveSendWireMessage(raw => host.send(raw), true);
    host.on("message", raw => bridge.handleIncomingWireMessage(raw.toString(), {
      onApplicationMessage: text => received.push(text),
    }));
    const identity = await createIdentity();
    const phone = await connect(sessionId + "?role=iphone", {origin});
    async function exchange(msg) {
      const reply = once(phone, "message");
      phone.send(JSON.stringify(msg));
      return JSON.parse((await reply)[0]);
    }
    const attempt = await beginHandshake(pairing, identity);
    const proof = await attempt.authenticate(await exchange(attempt.hello));
    const channel = proof.finish(await exchange(proof.auth));
    phone.send(JSON.stringify(channel.resume));
    phone.send(JSON.stringify(await channel.seal(sessionId)));
    return { received, sessionId, identity, pairing };
  }
  const peers = await Promise.all([pair(), pair()]);
  for (const peer of peers) {
    const result = await resolvePairing({...peer.pairing,sessionId:"old"},peer.identity);
    assert.equal(result.sessionId,peer.sessionId);
    await assert.rejects(connect(peer.sessionId + "?role=iphone",{origin:"https://elsewhere.example"}), /403/);
  }
  for (let i=0; i<50 && peers.some(p=>!p.received.length);i++) await new Promise(r=>setTimeout(r,10));
  for (const peer of peers) assert.deepEqual(peer.received,[peer.sessionId]);
  const control = await connect("control",{});
  const room = randomBytes(32).toString("base64");
  control.send("host:" + room);
  assert.equal(String((await once(control,"message"))[0]), "ready");
  const client = await connect("control",{origin});
  client.send("client:" + room);
  assert.equal(String((await once(control,"message"))[0]), "paired");
  const stats = await (await fetchLocal("http://" + base + "/health")).json();
  assert.equal(stats.relay.sessionsWithOpenMac,2);
  assert.equal(stats.rejected,2);
});

test("public quotas release slots when a connection closes", () => {
  const gate = createCommunity(origin);
  const req = { headers:{origin} };
  const peers = Array.from({length:24},()=>new EventEmitter());
  for (const ws of peers) gate.track(ws,req,"client");
  assert.equal(gate.accept(req,"client","/relay/control"),false);
  assert.equal(gate.accept(req,"another","/relay/control"),true);
  peers[0].terminate = () => peers[0].emit("close");
  for (let i=0;i<1501;i++) peers[0].emit("message",Buffer.from("x"),false);
  assert.equal(gate.meters.throttled,1);
  assert.equal(gate.accept(req,"client","/relay/control"),true);
  for (const ws of peers.slice(1)) ws.emit("close");
  assert.equal(gate.meters.sockets,0);
});
