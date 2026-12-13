// The parent owns authentication. The local worker has no network listener.
const { startBridge } = require("../phodex-bridge/src/bridge");
const remote = process.argv[2] === "remote";
const send = packet => { if (process.connected) process.send(packet); };
const { randomUUID } = require("node:crypto");
const { sharedEngine } = require("./shared.cjs");
let phone;
const engine = remote ? null : sharedEngine(
  raw => instance.receiveLocal(raw),
  (client,payload) => send({client,payload}),
);
const instance = startBridge({
  workbenchAccess:remote ? null : JSON.parse(process.argv[3] || "{}"),
  printPairingQr:false,
  onDeviceConnected(device) {
    phone = device ? randomUUID() : null;
    send({device,phone});
  },
  onRemoteRequest:remote ? payload => { if (phone) send({client:phone,payload}); } : null,
  onLocalReply:engine?.receive,
  onPairingSession:({ pairingPayload }) => send({ pairingPayload }),
  onBridgeStatus:status => {
    send({ status:status.connectionStatus });
    if (status.state === "error") setImmediate(() => process.exit(1));
  },
});
function shutdown() {
  instance.stop();
  setTimeout(() => process.exit(), 400).unref();
}
process.on("disconnect", shutdown);
process.on("message", msg => {
  if (msg.stop) return shutdown();
  if (msg.forget) return engine?.forget(msg.forget);
  if (typeof msg.payload !== "string" || !msg.client) return;
  if (!remote) engine.accept(msg.client,msg.payload);
  else if (phone === msg.client) instance.sendRemote(msg.payload);
});
send({ ready:true });
