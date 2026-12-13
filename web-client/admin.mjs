import { channel, challenge, route } from "./control.mjs";

const el = id => document.getElementById(id);
let ws, session, pending, poll, deadline, expiry;
const panel = el("adminPanel");
function disconnect(message) {
  clearInterval(poll);
  clearTimeout(deadline);
  if (ws) { ws.onclose = ws.onmessage = null; ws.close(); }
  ws = session = pending = null;
  hideCode();
  panel.close();
  el("phones").replaceChildren();
  el("note").textContent = message;
  el("submit").disabled = false;
}
function hideCode() {
  clearTimeout(expiry);
  el("codeBox").hidden = true;
  el("qrCanvas").width = 1;
}
function draw({ matrix, expiresAt }) {
  hideCode();
  const canvas = el("qrCanvas");
  canvas.width = canvas.height = (matrix.length + 8) * 6;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = "#111";
  matrix.forEach((row,y) => row.forEach((bit,x) => {
    if (bit) ctx.fillRect((x+4)*6,(y+4)*6,6,6);
  }));
  el("countdown").textContent = "仅供本人扫码 · " + new Date(expiresAt).toLocaleTimeString() + " 过期";
  el("codeBox").hidden = false;
  expiry = setTimeout(hideCode, Math.max(0, expiresAt-Date.now()));
}
function render({ remote, devices }) {
  const off = ["off","error"].includes(remote);
  if (remote !== "connected") hideCode();
  el("remoteStatus").textContent = ({ off:"已关闭", connected:"已连接", error:"连接失败" })[remote] || "连接中";
  el("switch").textContent = off ? "开启手机聊天" : "关闭手机聊天";
  el("switch").onclick = () => send(off ? "enable" : "disable");
  el("qr").disabled = remote !== "connected";
  el("rotate").disabled = off;
  el("phones").replaceChildren(...devices.map(({ id, online }) => {
    const row = document.createElement("div");
    const revoke = document.createElement("button");
    revoke.textContent = "撤销";
    revoke.onclick = () => send("revoke", id);
    row.append((online ? "在线 · " : "离线 · ") + id.slice(0,8), revoke);
    return row;
  }));
  if (!devices.length) el("phones").textContent = "暂无已配对手机";
}
function fail() { disconnect("无法连接。请核对公网密钥、电脑在线状态和公网管理开关。"); }
async function send(action, device) {
  if (pending || !session) return;
  const warning = { disable:"断开手机并取消下次自动开启聊天？", rotate:"旧码将失效，当前手机连接会中断。继续吗？",
    revoke:"撤销这部手机？当前手机连接会中断。" }[action];
  if (warning && !confirm(warning)) return;
  if (action !== "status") {
    hideCode();
    el("result").textContent = "处理中…";
  }
  pending = action;
  deadline = setTimeout(fail, 15000);
  const conn = ws;
  try { conn.send(await session.encode({ action, device })); }
  catch { if (ws === conn) fail(); }
}
el("loginForm").onsubmit = async event => {
  event.preventDefault();
  if (ws) return;
  el("submit").disabled = true;
  el("note").textContent = "正在验证工作台…";
  let secret = el("secret").value.trim();
  el("secret").value = "";
  try {
    const id = await route(secret);
    const prefix = location.pathname === "/community/admin" ? "/community" : "";
    const conn = ws = new WebSocket("wss://" + location.host + prefix + "/relay/control");
    deadline = setTimeout(fail, 12000);
    conn.onopen = () => conn.send("client:" + id);
    conn.onclose = fail;
    conn.onmessage = async ({ data }) => {
      try {
        if (ws !== conn) return;
        if (!session) {
          const nonce = challenge();
          const keys = await channel(secret, data, nonce, false);
          secret = "";
          if (ws !== conn) return;
          session = keys;
          conn.send(nonce);
          return;
        }
        const response = await session.decode(data);
        if (ws !== conn) return;
        clearTimeout(deadline);
        if (response.ready) {
          poll = setInterval(() => send("status"), 3000);
          return send("status");
        }
        if (response.error) el("result").textContent = "操作失败，请检查连接或重置二维码。";
        else {
          if (pending !== "status") el("result").textContent = "";
          if (response.data.qr) draw(response.data.qr);
          else render(response.data);
          if (!panel.open) panel.showModal();
        }
        pending = null;
      } catch { if (ws === conn) fail(); }
    };
  } catch { fail(); }
};
el("logout").onclick = panel.oncancel = () => disconnect("已退出公网管理");
el("qr").onclick = () => send("qr");
el("rotate").onclick = () => send("rotate");
window.onpagehide = () => disconnect("已退出公网管理");
