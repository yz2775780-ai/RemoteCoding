import { randomId, beginHandshake, resolvePairing } from "./secure-transport.mjs";

export async function deviceStore() {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open(location.pathname.startsWith("/community/") ? "rc-community" : "remodex-web", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("devices");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  function run(mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction("devices", mode);
      const result = action(tx.objectStore("devices"));
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  return {
    read: () => run("readonly", store => store.get("current")),
    save: device => run("readwrite", store => store.put(device, "current")),
    forget: () => run("readwrite", store => store.delete("current")),
  };
}

export const handoffNotice = "已在其他设备连接。点击「重新连接」可接回。";

const reasons = {
  4002: "电脑暂时离线，请检查 Bridge。若已重启，请重新扫码。",
  4003: handoffNotice,
  pairing_expired: "配对码已过期，请重新生成。",
  update_required: "通信版本不匹配，请更新 Bridge。",
  phone_not_trusted: "电脑已取消信任，请重新扫码。",
  phone_identity_changed: "设备身份已变更，请重新扫码。",
};

export class Connection {
  #pending = new Map();
  #closed = false;
  #localMode = false;
  #socket;
  #channel;
  #timer;
  #rejectReady;

  constructor(onEvent, onClose) {
    this.onEvent = onEvent;
    this.onClose = onClose;
  }

  async start({ pairing, identity, local, token }, trusted, automatic) {
    if (local) return this.#local(token);
    if (location.pathname.startsWith("/community/") &&
        pairing.relay !== "wss://" + location.host + "/community/relay") {
      throw new Error("请使用同一公益中继的配对码，自建用户请打开自己的手机网页。");
    }
    const target = trusted ? await resolvePairing(pairing, identity) : pairing;
    const attempt = await beginHandshake(target, identity, trusted);
    if (this.#closed) throw new Error("已取消连接");
    if (automatic) attempt.endpoint.searchParams.set("resume", "1");
    const socket = this.#socket = new WebSocket(attempt.endpoint);
    await new Promise((resolve, reject) => {
      this.#rejectReady = reject;
      this.#timer = setTimeout(() => this.close("配对超时，请检查网络与电脑。"), 15000);
      socket.onopen = () => socket.send(JSON.stringify(attempt.hello));
      socket.onclose = e => this.close(reasons[e.code] || "连接已断开，请重新连接。", e.code);
      let proof;
      let queue = Promise.resolve();
      const receive = async raw => {
        if (this.#closed) return;
        const message = JSON.parse(raw);
        if (message.kind === "secureError") {
          this.close(reasons[message.code] || "设备认证失败，请重新配对。");
        } else if (this.#channel) {
          const packet = await this.#channel.open(message);
          if (!this.#closed) this.#dispatch(JSON.parse(packet.payloadText));
        } else if (!proof) {
          proof = await attempt.authenticate(message);
          socket.send(JSON.stringify(proof.auth));
        } else {
          // Each new view reads authoritative history. Avoid replaying old UI actions.
          this.#channel = proof.finish(message);
          socket.send(JSON.stringify(this.#channel.resume));
          clearTimeout(this.#timer);
          this.#rejectReady = null;
          resolve();
        }
      };
      socket.onmessage = event => {
        queue = queue.then(() => receive(event.data)).catch(() => {
          this.close("身份或消息校验失败，已断开连接。请核对配对信息。");
        });
      };
    });
    await this.request("initialize", {
      clientInfo: { name: "remodex_web", title: "RemoteCoding", version: "0.1.0" },
      capabilities: { experimentalApi: true },
    });
    await this.send({ method: "initialized" });
  }

  async #local(token) {
    const socket = this.#socket = new WebSocket("ws://" + location.host + "/chat");
    await new Promise((resolve, reject) => {
      this.#timer = setTimeout(() => this.close("本地引擎启动超时。"), 15000);
      this.#rejectReady = reject;
      socket.onopen = () => socket.send(token);
      socket.onclose = event => {
        if (event.code === 4001) sessionStorage.removeItem("rc.local");
        this.close(event.code === 4011 ? "电脑权限已更新，请重新连接。" : event.code === 4001 ? "请重新登录。" : event.code === 4003 ? "聊天已切换到其他标签页。" :
          "本地连接已断开，请检查 Codex CLI 是否已安装。", event.code);
      };
      socket.onmessage = event => {
        const packet = JSON.parse(event.data);
        if (packet.ready) {
          this.#localMode = true;
          clearTimeout(this.#timer);
          this.#rejectReady = null;
          resolve();
        } else this.#dispatch(packet);
      };
    });
    await this.request("initialize", { clientInfo:{ name:"remodex_web", title:"RemoteCoding", version:"1.0.0" },
      capabilities:{ experimentalApi:true } });
    await this.send({ method:"initialized" });
  }

  #dispatch(packet) {
    if (packet.method) {
      // Old deltas are replaced by thread snapshots. Completion events must
      // still retire any approval requests preceding them in the replay.
      const settlement = packet.method === "serverRequest/resolved" || packet.method === "turn/completed";
      if (!packet.params?.remodexReplayedEvent || settlement) this.onEvent(packet);
      return;
    }
    const entry = this.#pending.get(packet.id);
    if (!entry) return;
    this.#pending.delete(packet.id);
    clearTimeout(entry.timer);
    if (packet.error) entry.reject(new Error(packet.error.message || "电脑请求失败"));
    else entry.resolve(packet.result);
  }

  async send(packet) {
    if (this.#closed || !(this.#channel || this.#localMode)) throw new Error("请先连接电脑");
    const frame = this.#localMode ? packet : await this.#channel.seal(JSON.stringify(packet));
    if (this.#socket.readyState !== WebSocket.OPEN) throw new Error("连接已关闭");
    this.#socket.send(JSON.stringify(frame));
  }

  request(method, params) {
    const id = randomId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new Error("电脑响应超时，请刷新会话核对结果。"));
      }, 30000);
      this.#pending.set(id, { resolve, reject, timer });
      this.send({ id, method, params }).catch(error => {
        clearTimeout(timer);
        this.#pending.delete(id);
        reject(error);
      });
    });
  }

  close(reason = "", code) {
    if (this.#closed) return;
    this.#closed = true;
    clearTimeout(this.#timer);
    this.#socket?.close();
    const error = new Error(reason || "连接已关闭");
    this.#rejectReady?.(error);
    for (const entry of this.#pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    this.#pending.clear();
    this.onClose(reason, code);
  }
}
