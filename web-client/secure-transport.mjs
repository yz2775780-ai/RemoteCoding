// Browser peer of phodex-bridge/src/secure-transport.js. No Node APIs or relay secrets.
const protocolVersion = 2;
const handshakeTag = "remodex-e2ee-v1"; // Wire label remains v1 in protocol 2.
const utf8 = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function encode(bytes) {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

function decode(text, size) {
  if (typeof text !== "string") throw new Error("Invalid base64 field");
  const bytes = Uint8Array.from(atob(text), char => char.charCodeAt(0));
  if (size !== undefined && bytes.length !== size) throw new Error("Invalid field size");
  return bytes;
}

function concat(...parts) {
  const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function field(value) {
  const bytes = value instanceof Uint8Array ? value : utf8.encode(String(value));
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, bytes.length);
  return concat(length, bytes);
}

function transcript(client, server) {
  return concat(...[
    handshakeTag, client.sessionId, protocolVersion, client.handshakeMode, server.keyEpoch,
    server.macDeviceId, client.phoneDeviceId, decode(server.macIdentityPublicKey, 32),
    decode(client.phoneIdentityPublicKey, 32), decode(server.macEphemeralPublicKey, 32),
    decode(client.phoneEphemeralPublicKey, 32), decode(client.clientNonce, 32),
    decode(server.serverNonce, 32), server.expiresAtForTranscript,
  ].map(field));
}

export function randomId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64;
  b[8] = (b[8] & 63) | 128;
  return Array.from(b, (n, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + n.toString(16).padStart(2, "0")).join("");
}

async function nativePair(name, usages) {
  try {
    return await crypto.subtle.generateKey(name, false, usages);
  } catch (error) {
    if (error.name !== "NotSupportedError" || !globalThis.nacl) throw error;
    return null;
  }
}

async function sign(identity, bytes) {
  if (!identity.wrappedSeed) return crypto.subtle.sign("Ed25519", identity.privateKey, bytes);
  const seed = new Uint8Array(await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: identity.iv }, identity.privateKey, identity.wrappedSeed));
  const pair = globalThis.nacl.sign.keyPair.fromSeed(seed);
  try { return globalThis.nacl.sign.detached(bytes, pair.secretKey); }
  finally { seed.fill(0); pair.secretKey.fill(0); }
}

async function verifyMac(key, signature, bytes) {
  try {
    const peer = await crypto.subtle.importKey("raw", key, "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", peer, signature, bytes);
  } catch (error) {
    if (error.name !== "NotSupportedError" || !globalThis.nacl) throw error;
    return globalThis.nacl.sign.detached.verify(bytes, signature, key);
  }
}

export async function createIdentity() {
  const keys = await nativePair("Ed25519", ["sign", "verify"]);
  if (!keys) {
    const privateKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const seed = crypto.getRandomValues(new Uint8Array(32));
    const pair = globalThis.nacl.sign.keyPair.fromSeed(seed);
    try {
      const wrappedSeed = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, privateKey, seed);
      return { phoneDeviceId: randomId(), phoneIdentityPublicKey: encode(pair.publicKey), privateKey, iv, wrappedSeed };
    } finally { seed.fill(0); pair.secretKey.fill(0); }
  }
  return {
    phoneDeviceId: randomId(),
    phoneIdentityPublicKey: encode(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey))),
    privateKey: keys.privateKey,
  };
}

export function relayEndpoint(pairing, trusted = false) {
  const { v, relay, sessionId, macDeviceId, macIdentityPublicKey, expiresAt } = pairing;
  if (v !== protocolVersion || typeof sessionId !== "string" || !/^[\w-]+$/.test(sessionId)
      || typeof macDeviceId !== "string" || !macDeviceId.trim()) {
    throw new Error("Invalid V2 pairing");
  }
  decode(macIdentityPublicKey, 32);
  if (!trusted && (!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now())) {
    throw new Error("Pairing expired");
  }
  const url = new URL(relay);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "wss:" && !(loopback && url.protocol === "ws:")) {
    throw new Error("Remote pairing requires WSS");
  }
  if (url.username || url.password || url.search || url.hash) throw new Error("Invalid relay URL");
  url.pathname = url.pathname.replace(/\/+$/, "") + "/" + sessionId;
  url.searchParams.set("role", "iphone");
  return url;
}

// A restarted Bridge gets a new session route. Only sign for the paired,
// same-origin relay and verify its response against the original Mac identity.
export async function resolvePairing(pairing, identity) {
  const url = new URL(pairing.relay);
  if (url.protocol !== "wss:" || url.host !== location.host) return pairing;
  url.protocol = "https:";
  url.pathname = url.pathname.replace(/\/+$/, "") + "/v1/trusted/session/resolve";
  const { macDeviceId } = pairing;
  const { phoneDeviceId, phoneIdentityPublicKey } = identity;
  const nonce = randomId();
  const timestamp = Date.now();
  const bytes = concat(...["remodex-trusted-session-resolve-v1", macDeviceId, phoneDeviceId,
    decode(phoneIdentityPublicKey, 32), nonce, timestamp].map(field));
  const proof = await sign(identity, bytes);
  const response = await fetch(url, {
    method: "POST", credentials: "omit", redirect: "error", signal: AbortSignal.timeout?.(8000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ macDeviceId, phoneDeviceId, phoneIdentityPublicKey,
      nonce, timestamp, signature: encode(new Uint8Array(proof)) }),
  });
  if (response.status === 403) throw new Error("配对已失效，请重新扫码。");
  if (!response.ok) return pairing;
  const peer = await response.json();
  if (peer.macDeviceId !== macDeviceId || peer.macIdentityPublicKey !== pairing.macIdentityPublicKey) {
    throw new Error("电脑身份不匹配，请核对设备。");
  }
  return { ...pairing, sessionId: peer.sessionId };
}

async function deriveKeys(client, server, ephemeral, bytes) {
  const raw = decode(server.macEphemeralPublicKey, 32);
  let secret;
  if (ephemeral instanceof Uint8Array) {
    secret = globalThis.nacl.scalarMult(ephemeral, raw);
    ephemeral.fill(0);
    if (!secret.some(Boolean)) throw new Error("Invalid Mac ephemeral key");
  } else {
    const peer = await crypto.subtle.importKey("raw", raw, "X25519", false, []);
    secret = await crypto.subtle.deriveBits({ name: "X25519", public: peer }, ephemeral, 256);
  }
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  const salt = await crypto.subtle.digest("SHA-256", bytes);
  const prefix = [handshakeTag, client.sessionId, server.macDeviceId,
    client.phoneDeviceId, server.keyEpoch].join("|");
  function derive(direction, usage) {
    const info = utf8.encode(prefix + "|" + direction);
    return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt, info },
      material, { name: "AES-GCM", length: 256 }, false, [usage]);
  }
  return {
    outbound: await derive("phoneToMac", "encrypt"),
    inbound: await derive("macToPhone", "decrypt"),
  };
}

// A new attempt always gets a new ephemeral key. Only a previously verified peer
// record may be passed in trusted mode. A scanned QR always uses bootstrap.
export async function beginHandshake(pairing, identity, trusted = false) {
  const endpoint = relayEndpoint(pairing, trusted);
  const { sessionId, macIdentityPublicKey, macDeviceId, expiresAt } = pairing;
  const { phoneDeviceId, phoneIdentityPublicKey } = identity;
  const ephemeral = await nativePair("X25519", ["deriveBits"]);
  const privateKey = ephemeral?.privateKey ?? crypto.getRandomValues(new Uint8Array(32));
  const publicBytes = ephemeral ? await crypto.subtle.exportKey("raw", ephemeral.publicKey)
    : globalThis.nacl.scalarMult.base(privateKey);
  const hello = Object.freeze({
    kind: "clientHello", protocolVersion, sessionId, phoneDeviceId, phoneIdentityPublicKey,
    handshakeMode: trusted ? "trusted_reconnect" : "qr_bootstrap",
    phoneEphemeralPublicKey: encode(new Uint8Array(publicBytes)),
    clientNonce: encode(crypto.getRandomValues(new Uint8Array(32))),
  });
  let consumed = false;
  async function authenticate(message) {
    const server = { ...message };
    if (consumed) throw new Error("Handshake already consumed");
    consumed = true;
    const { keyEpoch, bridgeReplayEpoch } = server;
    if (server.kind !== "serverHello" || server.protocolVersion !== protocolVersion
        || server.sessionId !== sessionId || server.macDeviceId !== macDeviceId
        || server.macIdentityPublicKey !== macIdentityPublicKey || server.clientNonce !== hello.clientNonce
        || server.handshakeMode !== hello.handshakeMode || !Number.isSafeInteger(keyEpoch) || keyEpoch < 1
        || server.expiresAtForTranscript !== (trusted ? 0 : expiresAt)
        || (!trusted && expiresAt <= Date.now())) {
      throw new Error("Mac handshake mismatch");
    }
    const bytes = transcript(hello, server);
    const peer = decode(macIdentityPublicKey, 32);
    const signature = decode(server.macSignature, 64);
    if (!await verifyMac(peer, signature, bytes)) {
      throw new Error("Invalid Mac signature");
    }
    const keys = await deriveKeys(hello, server, privateKey, bytes);
    const proof = await sign(identity, concat(bytes, field("client-auth")));
    const auth = { kind: "clientAuth", sessionId, phoneDeviceId, keyEpoch,
      phoneSignature: encode(new Uint8Array(proof)) };
    let opened = false;
    function finish(ready, cursor) {
      if (opened || ready.kind !== "secureReady" || ready.sessionId !== sessionId
          || ready.macDeviceId !== macDeviceId || ready.keyEpoch !== keyEpoch) {
        throw new Error("Unexpected secureReady");
      }
      opened = true;
      const resume = { kind: "resumeState", sessionId, keyEpoch, bridgeReplayEpoch,
        lastAppliedBridgeOutboundSeq: 0 };
      if (trusted && cursor) {
        resume.bridgeReplayEpoch = cursor.bridgeReplayEpoch;
        resume.lastAppliedBridgeOutboundSeq = cursor.lastAppliedBridgeOutboundSeq;
      }
      return { resume, ...channel(keys, sessionId, keyEpoch) };
    }
    return { auth, finish };
  }
  return { endpoint, hello, authenticate };
}

function gcm(direction, counter) {
  const iv = new Uint8Array(12);
  iv[0] = direction;
  new DataView(iv.buffer).setBigUint64(4, BigInt(counter));
  return { name: "AES-GCM", iv };
}

function channel(keys, sessionId, keyEpoch) {
  let outgoing = 0;
  let received = -1;
  async function seal(payloadText) {
    if (typeof payloadText !== "string" || !payloadText.trim()) throw new Error("Empty payload");
    if (!Number.isSafeInteger(outgoing)) throw new Error("Reconnect required");
    const counter = outgoing++;
    const plaintext = utf8.encode(JSON.stringify({ payloadText }));
    const encrypted = new Uint8Array(await crypto.subtle.encrypt(gcm(2, counter), keys.outbound, plaintext));
    return {
      kind: "encryptedEnvelope", v: protocolVersion, sessionId, keyEpoch, sender: "iphone", counter,
      ciphertext: encode(encrypted.subarray(0, -16)), tag: encode(encrypted.subarray(-16)),
    };
  }
  async function open(envelope) {
    const { counter } = envelope;
    if (envelope.kind !== "encryptedEnvelope" || envelope.v !== protocolVersion
        || envelope.sessionId !== sessionId || envelope.keyEpoch !== keyEpoch || envelope.sender !== "mac"
        || !Number.isSafeInteger(counter) || counter <= received) {
      throw new Error("Invalid or replayed envelope");
    }
    const data = concat(decode(envelope.ciphertext), decode(envelope.tag, 16));
    const plaintext = await crypto.subtle.decrypt(gcm(1, counter), keys.inbound, data);
    const payload = JSON.parse(decoder.decode(plaintext));
    if (typeof payload?.payloadText !== "string") throw new Error("Invalid payload");
    received = counter;
    return payload;
  }
  // WebCrypto is asynchronous. Serialize each direction to preserve wire order
  // even when two messages arrive before the first authentication completes.
  return { seal: ordered(seal), open: ordered(open) };
}

function ordered(operation) {
  let previous = Promise.resolve();
  return value => {
    const result = previous.then(() => operation(value));
    previous = result.catch(() => {});
    return result;
  };
}
