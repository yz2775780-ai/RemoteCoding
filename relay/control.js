// Modified by RemoteCoding contributors. See NOTICE.
const { WebSocketServer } = require("ws");

function createControlRelay() {
  const rooms = new Map();
  const hub = new WebSocketServer({ noServer:true, maxPayload:128 * 1024 });
  hub.on("connection", socket => {
    if (hub.clients.size > 512) return socket.terminate();
    let peer, room;
    const timer = setTimeout(() => socket.terminate(), 6000);
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 25000);
    socket.on("pong", () => { alive = true; });
    socket.on("error", () => socket.terminate());
    socket.on("close", () => {
      clearTimeout(timer);
      clearInterval(heartbeat);
      if (rooms.get(room) === socket) rooms.delete(room);
      peer?.terminate();
    });
    socket.on("message", (data, binary) => {
      if (socket.readyState !== 1 || binary) return socket.terminate();
      if (room) {
        if (peer?.readyState !== 1 || peer.bufferedAmount > 262144) return socket.terminate();
        return peer.send(data.toString());
      }
      const match = /^(host|client):([A-Za-z0-9+/]{43}=)$/.exec(data.toString());
      if (!match) return socket.terminate();
      room = match[2];
      clearTimeout(timer);
      if (match[1] === "host") {
        if (rooms.has(room)) return socket.terminate();
        rooms.set(room, socket);
        socket.once("paired", other => { peer = other; socket.send("paired"); });
        socket.send("ready");
      } else {
        peer = rooms.get(room);
        if (peer?.readyState !== 1) return socket.terminate();
        rooms.delete(room);
        peer.emit("paired", socket);
      }
    });
  });
  return hub;
}
module.exports = { createControlRelay };
