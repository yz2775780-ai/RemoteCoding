import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createBridgeSecureTransport } from "../../phodex-bridge/src/secure-transport.js";
import { beginHandshake, createIdentity, relayEndpoint } from "../secure-transport.mjs";

// Exercise the actual Bridge without touching the developer's device trust store.
function fixture() {
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  const bridge = createBridgeSecureTransport({
    sessionId: "isolated-session",
    relayUrl: "wss://relay.example/relay",
    persistTrustedPhone: false,
    deviceState: {
      macDeviceId: "isolated-mac",
      macIdentityPrivateKey: Buffer.from(jwk.d, "base64url").toString("base64"),
      macIdentityPublicKey: Buffer.from(jwk.x, "base64url").toString("base64"),
      trustedPhones: {},
    },
  });
  const wire = [];
  const received = [];
  bridge.bindLiveSendWireMessage(raw => wire.push(JSON.parse(raw)));
  function send(message) {
    const replies = [];
    bridge.handleIncomingWireMessage(JSON.stringify(message), {
      sendControlMessage: reply => replies.push(reply),
      onApplicationMessage: text => received.push(text),
    });
    return replies[0];
  }
  return { pairing: bridge.createPairingPayload(), bridge, wire, received, send };
}

async function connect(mac, identity, cursor) {
  const attempt = await beginHandshake(mac.pairing, identity, Boolean(cursor));
  const proof = await attempt.authenticate(mac.send(attempt.hello));
  const ready = mac.send(proof.auth);
  const channel = proof.finish(ready, cursor);
  assert.throws(() => proof.finish(ready), /Unexpected secureReady/);
  mac.send(channel.resume);
  assert.ok(mac.bridge.isSecureChannelReady());
  return channel;
}

test("V2 bootstrap, bidirectional traffic and trusted reconnect with an acknowledged cursor", async () => {
  const mac = fixture();
  const identity = await createIdentity();
  assert.equal(identity.privateKey.extractable, false);
  assert.equal(relayEndpoint(mac.pairing).href, "wss://relay.example/relay/isolated-session?role=iphone");
  const channel = await connect(mac, identity);
  const request = JSON.stringify({ id: 1, method: "thread/list" });
  const envelope = await channel.seal(request);
  mac.send(envelope);
  assert.equal(mac.send(envelope).code, "invalid_envelope");
  assert.deepEqual(mac.received, [request]);

  const response = JSON.stringify({ id: 1, result: { data: ["会话"] } });
  mac.bridge.queueOutboundApplicationMessage(response);
  const frame = mac.wire.shift();
  await assert.rejects(channel.open({ ...frame, tag: btoa("0".repeat(16)) }), { name: "OperationError" });
  const [first, duplicate] = await Promise.allSettled([channel.open(frame), channel.open(frame)]);
  assert.equal(first.value.payloadText, response);
  assert.match(duplicate.reason.message, /replayed/);

  mac.bridge.queueOutboundApplicationMessage('{"id":2,"result":{}}');
  mac.wire.length = 0; // Drop the second delivery, then reconnect at the last applied event.
  mac.pairing.expiresAt = 0;
  const next = await connect(mac, structuredClone(identity), {
    bridgeReplayEpoch: channel.resume.bridgeReplayEpoch,
    lastAppliedBridgeOutboundSeq: first.value.bridgeOutboundSeq,
  });
  const replay = await next.open(mac.wire.shift());
  assert.equal(replay.bridgeOutboundSeq, 2);
  assert.equal(JSON.parse(replay.payloadText).id, 2);
  await assert.rejects(next.open(frame), /Invalid/);
});

test("refuses expired QR, remote plaintext, substituted identity and invalid signature", async () => {
  const mac = fixture();
  const identity = await createIdentity();
  assert.throws(() => relayEndpoint({ ...mac.pairing, expiresAt: 0 }), /expired/);
  assert.throws(() => relayEndpoint({ ...mac.pairing, relay: "ws://remote.example/relay" }), /WSS/);
  const attempt = await beginHandshake(mac.pairing, identity);
  const server = mac.send(attempt.hello);
  await assert.rejects(attempt.authenticate({ ...server, macDeviceId: "other" }), /mismatch/);
  const retry = await beginHandshake(mac.pairing, identity);
  const reply = mac.send(retry.hello);
  await assert.rejects(retry.authenticate({ ...reply, macSignature: btoa("0".repeat(64)) }), /signature/);
  assert.equal(mac.bridge.isSecureChannelReady(), false);
});
