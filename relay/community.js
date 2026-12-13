// Modified by RemoteCoding contributors. See NOTICE.
// Limits for a dedicated, loopback-only community process.
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
function createCommunity(origin) {
  if (!origin.startsWith("https://") || new URL(origin).origin !== origin) throw Error("Invalid community origin");
  const clients = new Map(), hosts = new Set();
  const meters = { sockets:0, rejected:0, received:0, bytes:0, throttled:0 };
  function accept(req, address, path) {
    const h = req.headers;
    const role = h["x-role"];
    if (h.origin && h.origin !== origin) return false;
    if (meters.sockets >= 256 || (clients.get(address) || 0) >= 24) return false;
    if (path === "/relay/control") return !role;
    if (!path.startsWith("/relay/") || !uuid.test(path.slice(7))) return false;
    if (role === "mac") {
      return !h.origin && h["x-remodex-handoff"] === "1" && uuid.test(h["x-mac-device-id"])
        && /^[a-zA-Z0-9+/]{43}=$/.test(h["x-mac-identity-public-key"] || "")
        && !hosts.has(h["x-mac-device-id"]);
    }
    return !role && h.origin === origin &&
      new URL(req.url, origin).searchParams.get("role") === "iphone";
  }
  function track(ws, req, address) {
    const host = req.headers["x-role"] === "mac" && req.headers["x-mac-device-id"];
    if (host) hosts.add(host);
    meters.sockets++;
    clients.set(address, (clients.get(address) || 0) + 1);
    ws.once("close", () => {
      meters.sockets--;
      if (host) hosts.delete(host);
      const remaining = clients.get(address) - 1;
      if (remaining) clients.set(address, remaining);
      else clients.delete(address);
    });
    let start = Date.now(), messages = 0, bytes = 0;
    ws.on("message", (data, binary) => {
      const now = Date.now();
      if (now - start >= 10000) { start = now; messages = bytes = 0; }
      meters.received++;
      meters.bytes += data.length;
      bytes += data.length;
      if (binary || ++messages > 1500 || bytes > 16 * 1024 * 1024) {
        meters.throttled++;
        ws.terminate();
      }
    });
  }
  return { accept, track, meters, origin };
}
module.exports = { createCommunity };
