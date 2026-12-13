import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import nacl from "tweetnacl";
import { createMobileChannels } from "../../phodex-bridge/src/mobile-channels.js";
import { beginHandshake, createIdentity } from "../secure-transport.mjs";

function setup() {
  const jwk = generateKeyPairSync("ed25519").privateKey.export({ format: "jwk" });
  let state = {
    macDeviceId: "mac",
    macIdentityPrivateKey: Buffer.from(jwk.d, "base64url").toString("base64"),
    macIdentityPublicKey: Buffer.from(jwk.x, "base64url").toString("base64"),
    trustedPhones: {},
  };
  const sent = [];
  const received = [];
  const mac = createMobileChannels({
    sessionId: randomUUID(), relayUrl: "wss://relay.example/relay",
    persistTrustedPhone: false, deviceState: state, getDeviceState: () => state,
    onTrustedPhoneUpdate(next) { state = next; },
  });
  const pairing = mac.createPairingPayload();
  mac.bindLiveSendWireMessage(raw => sent.push(JSON.parse(raw)), true);
  function phone() {
    const route = randomUUID();
    function send(data) {
      mac.handleIncomingWireMessage(JSON.stringify({ route, ...data }), {
        onApplicationMessage: text => received.push(text),
      });
    }
    function wire(message) { send({ wire: JSON.stringify(message) }); }
    function exchange(message) {
      wire(message);
      const reply = sent.shift();
      assert.equal(reply.route, route);
      return JSON.parse(reply.wire);
    }
    async function handshake(identity, trusted = false) {
      const attempt = await beginHandshake(pairing, identity, trusted);
      return attempt.authenticate(exchange(attempt.hello));
    }
    async function connect(identity, trusted) {
      const proof = await handshake(identity, trusted);
      const channel = proof.finish(exchange(proof.auth));
      send({ activated: true });
      wire(channel.resume);
      return channel;
    }
    return { route, send, wire, exchange, handshake, connect };
  }
  return { mac, pairing, sent, received, phone, trusted: () => state.trustedPhones };
}

test("only an authenticated, live candidate takes over and both identities can return", async () => {
  const { mac, pairing, sent, received, phone, trusted } = setup();
  const a = phone(), b = phone();
  const first = await createIdentity(), second = await createIdentity();
  const channel = await a.connect(first);
  const auto = phone();
  const attempt = await beginHandshake(pairing, second);
  auto.send({ wire: JSON.stringify(attempt.hello), resume: true });
  assert.deepEqual(sent.shift(), { route: auto.route, busy: true });
  const proof = await b.handshake(second);
  const error = b.exchange({ ...proof.auth, phoneSignature: btoa("x".repeat(64)) });
  assert.equal(error.code, "invalid_phone_signature");
  b.send({ activated: true });
  assert.deepEqual(Object.keys(trusted()), [first.phoneDeviceId]);
  const other = phone();
  const valid = await other.handshake(second);
  assert.equal(other.exchange(valid.auth).kind, "secureReady");
  other.send({ closed: true });
  other.send({ activated: true });
  mac.queueOutboundApplicationMessage("still A");
  const frame = sent.shift();
  assert.equal(frame.route, a.route);
  assert.equal((await channel.open(JSON.parse(frame.wire))).payloadText, "still A");

  const next = await b.connect(second, true);
  assert.equal(Object.keys(trusted()).length, 2);
  a.wire(await channel.seal("old phone"));
  b.wire(await next.seal("current phone"));
  assert.deepEqual(received, ["current phone"]);
  mac.queueOutboundApplicationMessage("only B");
  assert.deepEqual(sent.map(frame => frame.route), [b.route]);
  sent.length = 0;
  pairing.expiresAt = 0;
  const back = phone();
  await back.connect(first, true);
  mac.queueOutboundApplicationMessage("back to A");
  assert.deepEqual(sent.map(frame => frame.route), [back.route]);
});

test("new sockets do not extend the original QR expiry", async t => {
  const { pairing, phone } = setup();
  const identity = await createIdentity();
  const attempt = await beginHandshake(pairing, identity);
  const pending = phone();
  const proof = await pending.handshake(identity);
  t.mock.method(Date, "now", () => pairing.expiresAt + 1);
  assert.equal(pending.exchange(proof.auth).code, "pairing_expired");
  assert.equal(phone().exchange(attempt.hello).code, "pairing_expired");
});

test("legacy crypto path signs and verifies V2 without storing a plaintext seed", async t => {
  const { phone, pairing } = setup();
  const before = globalThis.nacl;
  globalThis.nacl = nacl;
  t.after(() => { if (before) globalThis.nacl = before; else delete globalThis.nacl; });
  for (const name of ["generateKey", "importKey"]) {
    const original = crypto.subtle[name].bind(crypto.subtle);
    t.mock.method(crypto.subtle, name, async (...args) => {
      const algorithm = args[name === "generateKey" ? 0 : 2];
      if (["Ed25519", "X25519"].includes(algorithm)) {
        throw new DOMException("Algorithm: Unrecognized name", "NotSupportedError");
      }
      return original(...args);
    });
  }
  const identity = await createIdentity();
  assert.equal(identity.privateKey.extractable, false);
  assert.equal(identity.wrappedSeed.byteLength, 48);
  const peer = phone();
  const attempt = await beginHandshake(pairing, identity);
  const reply = peer.exchange(attempt.hello);
  await assert.rejects(attempt.authenticate({ ...reply, macSignature: btoa("x".repeat(64)) }), /signature/);
  await peer.connect(identity);
  await phone().connect(structuredClone(identity), true);
});
