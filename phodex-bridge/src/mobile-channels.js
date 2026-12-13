// Modified by RemoteCoding contributors. See NOTICE.
// A candidate gets a separate V2 handshake. Only a verified phone can replace
// the active transport. Neither a socket opening nor a clientHello owns the Mac.
const { createBridgeSecureTransport } = require("./secure-transport");

function createMobileChannels(options) {
  const legacy = createBridgeSecureTransport({ ...options, additive: true });
  const candidates = new Map();
  let active = null;
  let expiresAt = 0;
  let send;
  let handoff = false;

  function candidate(route) {
    const peer = { route };
    peer.write = wire => send(JSON.stringify({ route, wire }));
    peer.transport = createBridgeSecureTransport({
      ...options,
      additive: true,
      pairingExpiresAt: expiresAt,
      onSecureSessionReady(session) {
        // Wait for the relay to confirm this socket is still open before
        // retiring a working connection. A phone may vanish mid-handshake.
        peer.verified = session;
      },
    });
    peer.transport.bindLiveSendWireMessage(peer.write);
    candidates.set(route, peer);
    return peer;
  }

  function handleIncomingWireMessage(raw, handlers) {
    if (!handoff) return legacy.handleIncomingWireMessage(raw, handlers);
    let frame;
    try { frame = JSON.parse(raw); } catch { return false; }
    const route = frame?.route;
    if (typeof route !== "string" || !/^[a-f0-9-]{36}$/.test(route)) return false;
    if (frame.closed) {
      candidates.delete(route);
      if (active?.route === route) {
        active = null;
        options.onSecureSessionClosed?.();
      }
      return true;
    }
    if (frame.activated) {
      const peer = candidates.get(route);
      if (!peer?.verified) return false;
      candidates.delete(route);
      active = peer;
      options.onSecureSessionReady?.(peer.verified);
      return true;
    }
    if (typeof frame.wire !== "string" || !expiresAt) return false;
    const current = active?.route === route;
    if (!current && frame.resume && active) {
      candidates.delete(route);
      return send(JSON.stringify({ route, busy: true }));
    }
    let peer = current ? active : candidates.get(route);
    if (!peer) {
      // A late envelope from a retired route must not allocate a new channel.
      let hello;
      try { hello = JSON.parse(frame.wire); } catch { return false; }
      if (hello?.kind !== "clientHello") return false;
      peer = candidate(route);
    } else if (!current && peer.verified) {
      return false;
    }
    return peer.transport.handleIncomingWireMessage(frame.wire, {
      sendControlMessage(message) {
        send(JSON.stringify({ route, wire: JSON.stringify(message), activate: message.kind === "secureReady" }));
      },
      onApplicationMessage(text) {
        if (active === peer) handlers.onApplicationMessage(text);
      },
    });
  }

  return {
    createPairingPayload() {
      const pairing = legacy.createPairingPayload();
      expiresAt = pairing.expiresAt;
      return pairing;
    },
    bindLiveSendWireMessage(write, enabled) {
      candidates.clear();
      active = null;
      send = write;
      handoff = enabled;
      if (!handoff) legacy.bindLiveSendWireMessage(write);
    },
    handleIncomingWireMessage,
    queueOutboundApplicationMessage(text, write) {
      if (!handoff) return legacy.queueOutboundApplicationMessage(text, write);
      active?.transport.queueOutboundApplicationMessage(text, active.write);
    },
  };
}

module.exports = { createMobileChannels };
