import { fork } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync } from "node:fs";
import { randomBytes, createHash } from "node:crypto";
import { join } from "node:path";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(new URL("../phodex-bridge/package.json", import.meta.url));
const QRCode = require("qrcode-terminal/vendor/QRCode");
const level = require("qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel");
export const { WebSocketServer } = require("ws");
export const root = join(homedir(), ".remoteCoding");
export const random = () => randomBytes(32).toString("base64url");
export const hash = value => createHash("sha256").update(value).digest("hex");

export function store(path, data) {
  const file = path + "." + random();
  writeFileSync(file, JSON.stringify(data), { mode:0o600, flag:"wx" });
  renameSync(file, path);
}

export function communityAddress(origin) {
  if (!origin) return "";
  const url = new URL(origin);
  if (url.protocol !== "https:" || url.origin !== origin.replace(/\/$/, "")) throw Error("Invalid community origin");
  return "wss://" + url.host + "/community/relay";
}

export function relayAddress(value) {
  const url = new URL(value);
  if (url.protocol !== "wss:" || url.username || url.password || url.search || url.hash ||
      !/^\/(community\/)?relay\/?$/.test(url.pathname)) throw Error("请使用 wss://域名/relay");
  return url.origin + url.pathname.replace(/\/$/, "");
}

export class Runtime {
  constructor(name, notify) {
    this.name = name;
    this.directory = join(root, name);
    this.notify = notify;
    this.state = "off";
    this.historyPath = join(this.directory, "connections.json");
    this.connections = existsSync(this.historyPath) ? JSON.parse(readFileSync(this.historyPath, "utf8")) : {};
    mkdirSync(this.directory, { recursive:true, mode:0o700 });
  }
  start(relay, execution = {mode:"read-only"}) {
    if (this.child) throw Error("已经启动");
    this.state = "starting";
    const dir = this.directory;
    const env = { ...process.env, REMODEX_RELAY:relay || "ws://127.0.0.1/relay",
      REMODEX_DEVICE_STATE_DIR:dir, REMODEX_DEVICE_STATE_FILE:join(dir,"device-state.json"),
      REMODEX_DEVICE_STATE_KEYCHAIN_MOCK_FILE:join(dir,"mirror.json") };
    for (const key of ["REMODEX_CODEX_ENDPOINT", "PHODEX_CODEX_ENDPOINT", "REMODEX_PUSH_SERVICE_URL",
      "PHODEX_PUSH_SERVICE_URL"]) delete env[key];
    const args = this.name === "local" ? [this.name, JSON.stringify(execution)] : [this.name];
    const child = this.child = fork(new URL("worker.cjs", import.meta.url), args, {
      env, stdio:["ignore","ignore","ignore","ipc"], windowsHide:true,
    });
    child.on("message", packet => {
      if (child !== this.child) return;
      if (packet.ready && this.name === "local") this.state = "connected";
      if (packet.pairingPayload) this.pairing = packet.pairingPayload;
      if (packet.status && this.name === "remote") this.state = packet.status;
      if (this.state !== "connected" || packet.device === null) this.active = null;
      if (packet.device) {
        const id = hash(packet.device).slice(0,16);
        this.active = id;
        const now = Date.now();
        this.connections[id] = { first:this.connections[id]?.first || now, last:now };
        store(this.historyPath, this.connections);
      }
      if (Object.hasOwn(packet,"phone")) {
        if (this.phone) this.notify(null,this.phone);
        this.phone = packet.phone;
      }
      if (packet.payload) this.notify(packet.payload,packet.client);
    });
    const failed = () => {
      if (child !== this.child) return;
      this.child = null;
      this.pairing = null;
      this.active = null;
      this.state = "error";
      this.notify(null,this.phone);
      this.phone = null;
    };
    child.on("error", failed);
    child.on("exit", failed);
  }
  async stop() {
    if (this.phone) this.notify(null,this.phone);
    this.phone = null;
    this.active = null;
    const proc = this.child;
    this.state = "off";
    this.pairing = null;
    if (!proc) return;
    this.child = null;
    const end = once(proc, "exit");
    if (proc.connected) proc.send({ stop:true });
    const timer = setTimeout(() => proc.kill("SIGKILL"), 3500);
    try { await end; } finally { clearTimeout(timer); }
  }
  async ready() {
    for (let i = 0; i < 100 && this.child; i++) {
      if (this.state === "connected") return true;
      await delay(100);
    }
    return false;
  }
  phones() {
    const file = join(this.directory, "device-state.json");
    if (!existsSync(file)) return [];
    const data = JSON.parse(readFileSync(file, "utf8"));
    return Object.keys(data.trustedPhones).map(value => hash(value).slice(0,16));
  }
  revoke(id) {
    if (this.child) throw Error("请先停止远程连接");
    const file = join(this.directory, "device-state.json");
    if (!existsSync(file)) return;
    const data = JSON.parse(readFileSync(file, "utf8"));
    for (const key of Object.keys(data.trustedPhones)) {
      if (id === "*" || hash(key).slice(0,16) === id) delete data.trustedPhones[key];
    }
    if (id === "*") this.connections = {};
    else delete this.connections[id];
    store(this.historyPath, this.connections);
    store(join(this.directory,"mirror.json"), data);
    store(file, data);
  }
  qr() {
    if (this.state !== "connected" || !(this.pairing?.expiresAt > Date.now())) return null;
    const qr = new QRCode(-1, level.L);
    qr.addData(JSON.stringify(this.pairing));
    qr.make();
    return { matrix:qr.modules, expiresAt:this.pairing.expiresAt };
  }
}
