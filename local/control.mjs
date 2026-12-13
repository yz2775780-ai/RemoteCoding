import { challenge, route, channel } from "../web-client/control.mjs";
import { createRequire } from "node:module";
const WebSocket = createRequire(new URL("../phodex-bridge/package.json", import.meta.url))("ws");

export function connectControl(relay, secret, execute) {
  let stopped = false, retry, socket, state = "connecting";
  function connect() {
    const ws = socket = new WebSocket(relay + "/control", { maxPayload:8192, handshakeTimeout:10000 });
    const nonce = challenge();
    let session, phase = "opening", busy = false, deadline;
    const timeout = ms => {
      clearTimeout(deadline);
      deadline = setTimeout(() => ws.terminate(), ms);
    };
    timeout(15000);
    ws.on("open", async () => {
      const id = await route(secret);
      if (ws.readyState === 1) ws.send("host:" + id);
    });
    ws.on("error", () => ws.terminate());
    ws.on("close", () => {
      clearTimeout(deadline);
      state = "connecting";
      if (!stopped) retry = setTimeout(connect, 2000);
    });
    ws.on("ping", () => { if (phase === "waiting") timeout(65000); });
    ws.on("message", async bytes => {
      if (busy || stopped) return ws.terminate();
      busy = true;
      try {
        const text = bytes.toString();
        if (phase === "opening" && text === "ready") {
          phase = "waiting";
          state = "ready";
          timeout(65000);
        } else if (phase === "waiting" && text === "paired") {
          phase = "handshake";
          timeout(10000);
          ws.send(nonce);
        } else if (phase === "handshake") {
          session = await channel(secret, nonce, text, true);
          phase = "active";
          ws.send(await session.encode({ ready:true }));
        } else if (phase === "active") {
          const request = await session.decode(text);
          if (stopped || ws.readyState !== 1) return;
          state = "active";
          timeout(90000);
          let result;
          try { result = { data:await execute(request) }; }
          catch { result = { error:true }; }
          if (!stopped) ws.send(await session.encode(result));
        } else ws.terminate();
      } catch { ws.terminate(); }
      finally { busy = false; }
    });
  }
  connect();
  return { get state() { return state; }, stop() {
    stopped = true;
    clearTimeout(retry);
    socket.terminate();
  } };
}
