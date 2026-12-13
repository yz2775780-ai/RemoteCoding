import { connectControl } from "./control.mjs";
import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, mkdirSync, rmSync } from "node:fs";
import { join, delimiter } from "node:path";
import { loginStartup, openLocal, setLoginStartup } from "./autostart.mjs";
import { fileURLToPath } from "node:url";
import { serve } from "../web-client/server.mjs";
import { communityAddress, WebSocketServer, Runtime, hash, random, root, store, relayAddress } from "./runtime.mjs";

const background = process.argv.includes("--background");
process.chdir(fileURLToPath(new URL("../", import.meta.url)));
if (background) process.env.PATH = [join(root, "..", ".local", "bin"), process.env.PATH].join(delimiter);
if (process.platform === "darwin" && !process.env.NODE_EXTRA_CA_CERTS && existsSync("/etc/ssl/cert.pem")) {
  process.env.NODE_EXTRA_CA_CERTS = "/etc/ssl/cert.pem";
}
const host = "127.0.0.1:8787";
const origin = "http://" + host;
const keyFile = join(root, "admin.json");
const community = communityAddress(process.env.RC_COMMUNITY_ORIGIN ?? "https://remotecoding.aimath.top");
import accessRules from "../phodex-bridge/src/workbench-access.js";
const accessFile = join(root,"access.json");
function readAccess() {
  try { return accessRules.safePolicy(JSON.parse(readFileSync(accessFile,"utf8"))); }
  catch { return {mode:"read-only"}; }
}
let execution = readAccess(), changingAccess = false;
const localOnlyFile = join(root, "local-only.json");
const relayFile = join(root, "relay.json");
const autoFile = join(root, "auto-remote.json");
function autoRemote(enabled) {
  if (enabled) store(autoFile, relay);
  else rmSync(autoFile, { force:true });
}
const controlFile = join(root, "control.json");
let control;
function disableControl() {
  control?.stop();
  control = null;
  rmSync(controlFile, { force:true });
}
async function publicAction({ action, device }) {
  if (locked || closing || !control) throw Error();
  locked = true;
  try {
    if (action === "qr") return await manage("qr", {});
    if (action === "enable" && !remote.child) await manage(action, { relay });
    else if (["disable","rotate","revoke"].includes(action)) await manage(action, { device });
    else if (action !== "status") throw Error();
    const { remote:state, devices } = status();
    return { remote:state, devices };
  } finally { locked = false; }
}
const sessions = new Map();
let digest, relay = "", owner, locked = false, closing = false;
const events = [];
function log(text) {
  events.unshift(new Date().toLocaleTimeString() + "  " + text);
  events.splice(12);
}
function reset() {
  const key = random();
  digest = hash(key);
  store(keyFile, { digest });
  return key;
}
function installed(tool) {
  const names = process.platform === "win32" ? (tool === "codex" ? ["codex.cmd","codex.exe"] : ["claude.exe"]) : [tool];
  return process.env.PATH.split(delimiter).some(dir => names.some(name => existsSync(join(dir, name))));
}

function forget(client) {
  if (client && local.child?.connected) local.child.send({forget:client});
}
const local = new Runtime("local", (payload,client) => {
  if (!payload) {
    owner?.close(4010);
    if (remote.phone && remote.child?.connected) {
      remote.child.send({client:remote.phone,payload:JSON.stringify({method:"web/engineStopped"})});
    }
    return;
  }
  if (client && owner?.client === client && owner.readyState === 1) owner.send(payload);
  else if (client && remote.phone === client && remote.child?.connected) remote.child.send({client,payload});
});
const remote = new Runtime("remote", (payload,client) => {
  if (!payload) return forget(client);
  if (!client || client !== remote.phone || closing || changingAccess) return;
  // Node keeps IPC order while the shared worker starts.
  if (!local.child) local.start(null,execution);
  if (local.child?.connected) local.child.send({client,payload});
});
function status() {
  return { execution, control:control?.state || "off", local:local.state, remote:remote.state, relay, community, localOnly:existsSync(localOnlyFile), loginStartup:loginStartup(),
    autoRemote:existsSync(autoFile), devices:remote.phones().map(id => ({
      id, ...remote.connections[id], online:remote.state === "connected" && remote.active === id,
    })), events,
    platform:process.platform, codex:installed("codex"), claude:installed("claude") };
}
const wss = new WebSocketServer({ noServer:true, maxPayload:2**20 });
function valid(token) { return sessions.get(token) > Date.now(); }
function logout(token) {
  sessions.delete(token);
  for (const ws of wss.clients) if (ws.token === token) ws.close(4001);
}
setInterval(() => {
  for (const token of sessions.keys()) if (!valid(token)) logout(token);
}, 30000).unref();

async function manage(action, data) {
  switch (action) {
    case "access": {
      const next = accessRules.policy(data);
      if (JSON.stringify(next) === JSON.stringify(execution)) break;
      const restart = !!remote.child;
      store(accessFile, next);
      execution = next;
      for (const ws of wss.clients) ws.close(4011,"Permissions changed");
      await Promise.all([local.stop(), remote.stop()]);
      if (restart && !closing) remote.start(relay);
      log("执行权限已更新，已断开旧连接");
      break;
    }
    case "control-on": {
      if (!relay || control || remote.state !== "connected") throw Error();
      const secret = random();
      store(controlFile, { relay, secret });
      control = connectControl(relay, secret, publicAction);
      log("已开启公网管理");
      return { secret };
    }
    case "control-off":
      disableControl();
      log("已关闭公网管理");
      break;
    case "login-startup":
      setLoginStartup(data.enabled);
      log(data.enabled ? "已设为登录系统后启动" : "已取消登录系统后启动");
      break;
    case "auto-remote":
      if (typeof data.enabled !== "boolean" || (data.enabled && (!relay || remote.state !== "connected"))) throw Error();
      autoRemote(data.enabled);
      log(data.enabled ? "已开启自动连接中继" : "已取消自动连接中继");
      break;
    case "local-only":
      disableControl();
      autoRemote(false);
      await remote.stop();
      store(localOnlyFile, true);
      log("已切换到仅本机");
      break;
    case "enable": {
      const next = relayAddress(data.network === "community" ? community : data.relay);
      if (data.network && data.previous !== relay) throw Error("Relay changed");
      await remote.stop();
      if (relay !== next) {
        disableControl();
        autoRemote(false);
        remote.revoke("*");
      }
      rmSync(localOnlyFile, { force:true });
      store(relayFile, next);
      relay = next;
      remote.start(relay);
      log("已启动远程连接");
      break;
    }
    case "rotate":
      if (!relay || !remote.child) throw Error();
      await remote.stop();
      remote.start(relay);
      log("已重启远程桥接并换码");
      break;
    case "disable":
    case "emergency":
    case "revoke": {
      if (action === "revoke" && !remote.phones().includes(data.device)) throw Error();
      if (action === "emergency") disableControl();
      const restart = action === "revoke" && remote.child;
      await remote.stop();
      if (action !== "revoke") autoRemote(false);
      if (action !== "disable") remote.revoke(action === "emergency" ? "*" : data.device);
      if (restart) remote.start(relay);
      log(action === "disable" ? "已关闭远程" : action === "emergency" ? "已停止远程并撤销所有设备" : "已撤销设备");
      break;
    }
    case "qr": {
      const qr = remote.qr();
      if (!qr) throw Error();
      return { qr };
    }
    case "new-key": {
      disableControl();
      const key = reset();
      for (const token of sessions.keys()) logout(token);
      log("已重置管理密钥");
      return { key };
    }
    default: throw Error();
  }
  return status();
}

let attempts = [];
async function api(req, res) {
  function reply(code, data = {}) {
    res.writeHead(code, { "Content-Type":"application/json", "Cache-Control":"no-store" });
    res.end(JSON.stringify(data));
  }
  if (req.method !== "POST" || req.headers.origin !== origin ||
      req.headers["content-type"] !== "application/json") return reply(403);
  try {
    let body = "";
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 4096) return reply(413);
    }
    const data = JSON.parse(body);
    const action = req.url.slice(5);
    if (action === "login") {
      attempts = attempts.filter(time => time > Date.now() - 60000);
      if (attempts.length >= 10) return reply(429);
      if (typeof data.key !== "string" || !timingSafeEqual(Buffer.from(hash(data.key)), Buffer.from(digest))) {
        attempts.push(Date.now());
        log("登录失败");
        return reply(401);
      }
      const token = random();
      sessions.set(token, Date.now() + 12 * 3600000);
      log("本机登录成功");
      return reply(200, { token });
    }
    const token = req.headers["x-local-session"];
    if (!valid(token)) return reply(401);
    if (action === "logout") { logout(token); return reply(200); }
    if (action === "status") return reply(200, status());
    if (locked || closing) return reply(409);
    if (action === "shutdown") {
      res.once("finish", shutdown);
      return reply(200, { stopping:true });
    }
    locked = true;
    changingAccess = action === "access";
    try { reply(200, await manage(action, data)); }
    finally { locked = changingAccess = false; }
  } catch { reply(400); }
}

const server = createServer((req, res) => {
  if (req.headers.host !== host || req.headers["x-forwarded-for"] || req.headers["x-forwarded-host"]) {
    return res.writeHead(403).end();
  }
  if (req.url.startsWith("/api/")) return api(req, res);
  if (req.url === "/admin") req.url = "/";
  return serve(req, res, true);
});
server.on("upgrade", (req, socket, head) => {
  if (closing || req.headers.host !== host || req.headers.origin !== origin || req.url !== "/chat" ||
      req.headers["x-forwarded-for"] || req.headers["x-forwarded-host"]) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    ws.on("error", () => ws.terminate());
    const timer = setTimeout(() => ws.terminate(), 5000);
    ws.on("close", () => {
      clearTimeout(timer);
      forget(ws.client);
      if (owner === ws) owner = null;
    });
    ws.once("message", async bytes => {
      const token = bytes.toString();
      if (!valid(token)) return ws.close(4001);
      if (closing || changingAccess) return ws.close(4011);
      clearTimeout(timer);
      ws.token = token;
      ws.client = random();
      owner?.close(4003);
      owner = ws;
      try {
        if (!local.child) local.start(null, execution);
        if (!await local.ready()) return ws.close(4010);
        if (owner !== ws || !valid(token)) return ws.close();
        ws.on("message", raw => {
          if (owner !== ws || !valid(token) || !local.child?.connected) return ws.close();
          local.child.send({ client:ws.client, payload:raw.toString() });
        });
        ws.send('{"ready":true}');
      } catch { ws.close(4010); }
    });
  });
});
server.on("error", error => {
  console.error(error.code === "EADDRINUSE" ? "8787 端口已被占用，请先停止已有实例。" : "本地服务启动失败");
  process.exitCode = 1;
  process.stdin.unref?.();
});
server.listen(8787, "127.0.0.1", () => {
  mkdirSync(root, { recursive:true, mode:0o700 });
  if (background && !existsSync(keyFile)) return server.close();
  if (!existsSync(keyFile) || process.argv.includes("--reset-key")) console.log("管理密钥（仅显示一次，请妥善保存）", reset());
  else digest = JSON.parse(readFileSync(keyFile, "utf8")).digest;
  if (existsSync(relayFile)) relay = relayAddress(JSON.parse(readFileSync(relayFile,"utf8")));
  if (existsSync(controlFile)) {
    try {
      const saved = JSON.parse(readFileSync(controlFile, "utf8"));
      if (relay && relay === saved.relay && /^[\w-]{43}$/.test(saved.secret) &&
          !process.argv.includes("--reset-key")) control = connectControl(relay, saved.secret, publicAction);
      else disableControl();
    } catch { log("公网管理配置异常，未连接"); }
  }
  if (existsSync(autoFile) && relay && !process.argv.includes("--reset-key")) {
    try {
      if (JSON.parse(readFileSync(autoFile, "utf8")) === relay) {
        remote.start(relay);
        log("已按启动偏好连接中继");
      } else autoRemote(false);
    } catch {
      log("自动连接失败，请手动检查中继");
    }
  }
  console.log("RemoteCoding\n聊天面板", origin, "\n管理后台", origin + "/admin",
    remote.child ? "\n正在连接中继。" : "\n手机远程访问已关闭。", "Ctrl+C 停止。");
  if (!background && process.env.REMOTE_CODING_NO_OPEN !== "1") openLocal(origin);
});
async function shutdown() {
  if (closing) return;
  closing = true;
  setTimeout(() => process.exit(0), 5000).unref();
  control?.stop();
  server.close();
  server.closeAllConnections();
  while (locked) await new Promise(resolve => setTimeout(resolve, 25));
  control?.stop();
  for (const ws of wss.clients) ws.terminate();
  await Promise.allSettled([local.stop(), remote.stop()]);
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
