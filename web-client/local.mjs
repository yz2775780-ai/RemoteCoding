const el = id => document.getElementById(id);
const sessionKey = "rc.local";
const token = () => sessionStorage.getItem(sessionKey);
let timer, exiting = false, pending = false, expires = 0;
let refreshVersion = 0, relayState;
const statusNames = { connected:"已连接", connecting:"连接中", starting:"启动中", off:"未开启",
  disconnected:"重连中", error:"启动失败" };

export async function call(action, args = {}) {
  const res = await fetch("/api/" + action, { method:"POST", headers:{
    "Content-Type":"application/json", "X-Local-Session":token() || "",
  }, body:JSON.stringify(args) });
  if (res.status === 401) {
    sessionStorage.removeItem(sessionKey);
    if (action !== "login") location.reload();
    throw Error("密钥不正确，请重新输入。");
  }
  if (res.status === 429) throw Error("尝试次数过多，请稍后再试。");
  if (!res.ok) throw Error(action === "qr" ? "配对码已过期或中继未连接，请检查状态并重置。" : "操作失败，请检查配置后重试。");
  return res.json();
}

function clearQR() {
  expires = 0;
  el("codeBox").hidden = true;
  const canvas = el("qrCanvas");
  canvas.width = 1;
}
function showQR({ matrix, expiresAt }) {
  const canvas = el("qrCanvas");
  canvas.width = canvas.height = (matrix.length + 8) * 6;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle = "#111";
  matrix.forEach((row, y) => row.forEach((dark, x) => {
    if (dark) ctx.fillRect((x + 4) * 6, (y + 4) * 6, 6, 6);
  }));
  expires = expiresAt;
  el("codeBox").hidden = false;
  tick();
}
function tick() {
  if (!expires) return;
  const sec = Math.ceil((expires - Date.now()) / 1000);
  if (sec < 1) {
    clearQR();
    el("panelNote").textContent = "二维码已过期，请点击重置。";
  } else el("countdown").textContent = "仅本人扫码 · " + Math.floor(sec/60) + ":" + String(sec%60).padStart(2,"0");
}
function restoreRelay() {
  el("relayForm").elements.network.value = relayState.mode;
  el("relayInput").value = relayState.address === relayState.community ? "" : relayState.address;
  relayChoice();
}

function relayChoice() {
  const { up, address, mode:current, auto } = relayState;
  const mode = el("relayForm").elements.network.value;
  const custom = mode === "custom";
  const local = mode === "local";
  const input = el("relayInput");
  const switching = up && (mode !== current || (custom && input.value.trim() !== address));
  el("customRelay").hidden = !custom;
  if (!custom) el("setupText").hidden = true;
  input.disabled = !custom || el("relayMode").disabled;
  el("cancelRelay").hidden = !switching;
  el("enableRemote").textContent = switching ? "切换连接方式" : local ? "切换到仅本机" : "开启远程";
  el("enableRemote").hidden = el("enableRemote").disabled = up && !switching;
  el("disableRemote").hidden = switching || local || (!up && !auto);
  el("pairActions").hidden = switching || (!up && !auto);
  const hint = custom ? "填写可信的 WSS 地址，手机在同域网页扫码。" :
    local ? "关闭手机访问和公网管理，保留配对。" : "免费转发加密消息，模型费用自理。";
  const active = current === "community" ? "官方公益中继" : "自建中继";
  el("relayHint").textContent = switching
    ? "当前仍使用" + active + "。" + (local ? "切换后保留手机配对。" : "更换中继后需重新扫码。")
    : up ? "手机扫码入口 " + address.replace(/^wss:/, "https:").replace(/relay\/?$/, "") : hint;
}

function accessChoice() {
  const mode = el("accessMode").value;
  const root = el("accessRoot");
  root.hidden = root.disabled = mode !== "workspace-write";
  root.required = !root.disabled;
  el("accessHint").textContent = ({
    "read-only":"查看和分析文件，不允许修改项目。",
    "workspace-write":"仅在指定项目内修改文件。智能助手和 Claude Code 仅使用文件工具。",
    "danger-full-access":"允许执行命令、修改和删除文件。请确保所有已配对设备均可信。",
  })[mode];
}

function render(info) {
  const access = el("accessMode");
  if (info.execution && !access.dataset.edited) {
    access.disabled = false;
    access.value = info.execution.mode;
    el("accessRoot").value = info.execution.workspace || "";
    accessChoice();
  }
  el("accessSummary").textContent = Array.from(access.options).find(o => o.value === info.execution?.mode)?.textContent || "";
  el("startupSummary").textContent = info.loginStartup ? "登录时启动" : "手动启动";
  el("platform").textContent = ({win32:"Windows",darwin:"macOS",linux:"Linux"})[info.platform] || info.platform;
  el("cliState").textContent = "Codex " + (info.codex ? "已检测" : "未在 PATH 找到") +
    "  ·  Claude Code " + (info.claude ? "已检测" : "未在 PATH 找到");
  if (el("serviceStatus").textContent === "连接中断") el("panelNote").textContent = "";
  for (const control of el("adminPanel").querySelectorAll('[data-action="new-key"],[data-action="emergency"],[data-action="shutdown"]')) control.disabled = false;
  const mode = el("relayMode");
  const official = mode.querySelector('[value="community"]');
  official.parentElement.hidden = official.disabled = !info.community;
  const up = !["off","error"].includes(info.remote);
  const current = info.localOnly ? "local" :
    info.community && (!info.relay || info.relay === info.community) ? "community" : "custom";
  const reset = !relayState || relayState.address !== info.relay || relayState.mode !== current ||
    relayState.community !== info.community;
  relayState = { mode:current, up, address:info.relay, community:info.community, auto:info.autoRemote };
  mode.disabled = false;
  if (reset) restoreRelay();
  else relayChoice();
  const enabled = info.control !== "off";
  el("controlStatus").textContent = ({ off:"已关闭", connecting:"连接中", ready:"等待登录", active:"管理中" })[info.control];
  el("controlOn").hidden = enabled;
  el("controlOn").disabled = info.remote !== "connected";
  el("controlOff").hidden = el("controlLink").hidden = !enabled;
  el("controlOff").disabled = !enabled;
  if (enabled) el("controlLink").href = "https://" + new URL(info.relay).host + (new URL(info.relay).pathname === "/community/relay" ? "/community/admin" : "/admin");
  el("serviceStatus").textContent = "运行中";
  el("chatStatus").textContent = "本机聊天" + (info.local === "off" ? "待命" : statusNames[info.local] || "等待中");
  el("remoteStatus").textContent = info.remote === "off" ? "已关闭" : "中继" + (statusNames[info.remote] || "等待中");
  if (el("panelNote").textContent === "正在连接，请等待状态变为已连接。" &&
      ["connected","error","disconnected"].includes(info.remote)) {
    el("panelNote").textContent = info.remote === "connected" ? "" : "中继暂时不可达，请检查网络或切换中继。";
  }
  const online = info.devices.find(d => d.online);
  el("phoneStatus").textContent = online ? "手机在线 · " + online.id.slice(0,8) + "。" : "暂无手机在线。";
  el("loginStartup").checked = !!info.loginStartup;
  el("loginStartup").disabled = info.loginStartup == null;
  el("autoRemote").checked = info.autoRemote;
  el("autoRemote").disabled = !info.autoRemote && info.remote !== "connected";
  el("autoHint").textContent = el("autoRemote").disabled ? "请先连接中继" : "关闭远程会同时取消此选项";

  el("remoteStatus").classList.toggle("connected", info.remote === "connected");
  el("showCode").disabled = info.remote !== "connected";
  el("rotate").disabled = !up;
  el("disableRemote").disabled = !up && !info.autoRemote;
  if (info.remote !== "connected") clearQR();
  el("phones").replaceChildren();
  el("phoneCount").textContent = info.devices.length;
  for (const { id, first, last, online } of info.devices) {
    const row = document.createElement("div");
    const button = document.createElement("button");
    button.textContent = "撤销";
    button.onclick = () => act("revoke", { device:id });
    const label = document.createElement("span");
    label.textContent = (online ? "在线 · " : "离线 · ") + id.slice(0,8);
    if (online) label.dataset.online = "1";
    if (last) {
      const date = ts => new Date(ts).toLocaleString("zh-CN");
      const time = document.createElement("small");
      time.textContent = "首次 " + date(first) + " · 最近 " + date(last);
      label.append(time);
    }
    row.append(label, button);
    el("phones").append(row);
  }
  el("localEvents").textContent = info.events.join("\n") || "暂无记录";
}
async function refresh() {
  const version = ++refreshVersion;
  try {
    const info = await call("status");
    if (version !== refreshVersion || !el("adminPanel").open) return;
    render(info);
  } catch {
    if (version !== refreshVersion || !el("adminPanel").open) return;
    el("remoteStatus").classList.remove("connected");
    el("serviceStatus").textContent = "连接中断";
    el("chatStatus").textContent = el("remoteStatus").textContent = "状态未知";
    el("phoneStatus").textContent = "";
    el("phones").replaceChildren();
    el("phoneCount").textContent = "—";
    for (const control of el("adminPanel").querySelectorAll("[data-action],#enableRemote,#cancelRelay,#relayMode,#relayInput")) control.disabled = true;
    clearQR();
    el("panelNote").textContent = "无法读取服务状态。请确认本机工作台正在运行。";
  }
}
async function act(action, args = {}) {
  if (pending) return;
  const warning = {
    "control-on":"允许公网管理手机配对和远程开关？关闭手机聊天后管理通道仍将在线。",
    "control-off":"断开公网管理并永久注销当前公网密钥？",
    rotate:"重启远程连接并立即换码？已配对设备仍可重连。远程任务可能中断。",
    shutdown:"退出 RemoteCoding？本机和手机连接将断开，正在执行的任务会被中断。配置和配对将保留。",
    "local-only":"关闭手机访问和公网管理？会注销公网管理密钥，保留手机配对。",
    emergency:"同时关闭公网管理和手机聊天并撤销所有手机？之后必须重新扫码。",
    disable:"关闭手机聊天并取消自动开启？远程任务可能中断，手机配对和公网管理设置保留。",
    revoke:"撤销该设备？这会重启远程桥接，当前远程任务可能中断。",
    "new-key":"同时注销公网管理密钥，重置本机密钥并退出全部本机登录？请保存接下来显示的新密钥。",
  }[action];
  if (warning && !confirm(warning)) {
    if (action === "local-only") restoreRelay();
    return;
  }
  pending = true;
  const controls = [...el("adminPanel").querySelectorAll("[data-action], #enableRemote,#cancelRelay, #relayMode, #relayInput")].filter(b => !b.disabled);
  for (const control of controls) control.disabled = true;
  el("backChat").disabled = true;
  refreshVersion++;
  el("panelNote").textContent = "处理中…";
  if (!["login-startup","auto-remote"].includes(action)) clearQR();
  try {
    const data = await call(action, args);
    if (action === "shutdown") {
      sessionStorage.removeItem(sessionKey);
      clearInterval(timer);
      const note = el("panelNote");
      note.textContent = "已发送退出指令，可以关闭此页。再次使用时请重新启动 RemoteCoding。";
      el("adminPanel").replaceChildren(note);
      note.hidden = false;
      el("adminPanel").oncancel = event => event.preventDefault();
      exiting = true;
      return;
    }
    if (action === "control-on") {
      prompt("公网管理密钥只显示一次，请保存。它可以授权新手机。", data.secret);
      el("panelNote").textContent = "";
      return;
    }
    if (action === "new-key") {
      sessionStorage.removeItem(sessionKey);
      prompt("新管理密钥只显示一次，请立即复制保存。", data.key);
      return location.reload();
    }
    if (!el("adminPanel").open) return;
    if (action === "enable" || action === "local-only") relayState = undefined;
    if (action === "qr") showQR(data.qr);
    else render(data);
    el("panelNote").textContent = action === "rotate" ? "旧码已作废。连接成功后点击显示二维码。" :
      action === "enable" ? "正在连接，请等待状态变为已连接。" :
      action === "local-only" ? "已切换到仅本机。" : "";
  } catch (error) {
    if (action === "login-startup" || action === "auto-remote") {
      el(action === "login-startup" ? "loginStartup" : "autoRemote").checked = !args.enabled;
    }
    el("panelNote").textContent = error.message;
  }
  finally {
    if (exiting) return;
    pending = false;
    el("backChat").disabled = false;
    for (const control of controls) control.disabled = false;
    if (el("adminPanel").open) {
      el("showCode").disabled = el("remoteStatus").textContent !== "中继已连接";
      await refresh();
    }
  }
}
function toggle(open) {
  if (!open) return el("adminPanel").close();
  if (el("adminPanel").open) return;
  history.replaceState(null, "", "/admin");
  el("panelNote").textContent = "";
  relayState = undefined;
  delete el("accessMode").dataset.edited;
  el("saveAccess").disabled = true;
  el("accessNote").textContent = "";
  el("adminPanel").showModal();
  refresh();
  timer = setInterval(() => { tick(); if (!pending) refresh(); }, 1500);
}
export function offline(message) {
  el("pair").hidden = true;
  el("localGate").hidden = false;
  el("loginNote").textContent = message || "连接已关闭。";
  el("keyInput").hidden = !!token();
  el("keyInput").required = !token();
  el("signIn").textContent = token() ? "重新连接" : "登录工作台";
  el("gateAdmin").hidden = !token();
}
export function initLocal(connect) {
  let adminOnly = false;
  el("pair").hidden = true;
  el("manage").hidden = false;
  el("disconnect").textContent = "退出";
  el("disconnect").onclick = async () => {
    try { await call("logout"); } finally { sessionStorage.removeItem(sessionKey); location.reload(); }
  };
  el("manage").onclick = el("gateAdmin").onclick = () => toggle(true);
  el("backChat").onclick = () => toggle(false);
  el("adminPanel").oncancel = e => { if (pending) e.preventDefault(); };
  el("adminPanel").onclose = () => {
    clearInterval(timer);
    refreshVersion++;
    clearQR();
    history.replaceState(null, "", "/");
    if (adminOnly && token() && !exiting) enter().catch(error => offline(error.message));
  };
  for (const btn of el("adminPanel").querySelectorAll("[data-action]")) {
    if (btn.type === "checkbox") btn.onchange = () => act(btn.dataset.action, { enabled:btn.checked });
    else btn.onclick = () => act(btn.dataset.action);
  }
  const access = el("accessMode");
  access.onchange = el("accessRoot").oninput = () => {
    access.dataset.edited = "1";
    el("saveAccess").disabled = false;
    el("accessNote").textContent = "";
    accessChoice();
  };
  el("accessForm").onsubmit = async event => {
    event.preventDefault();
    if (pending || access.disabled || !access.dataset.edited) return;
    if (!confirm("应用「" + access.selectedOptions[0].textContent + "」将中断当前任务并重新连接。继续吗？")) return;
    pending = true;
    el("saveAccess").disabled = true;
    try {
      await call("access", {mode:access.value, workspace:el("accessRoot").value.trim()});
      location.reload();
    } catch (error) {
      el("accessNote").textContent = access.value === "workspace-write" ? "请检查项目目录和登录状态" : error.message;
      el("saveAccess").disabled = false;
    } finally { pending = false; }
  };
  const copy = el("copySetup");
  copy.onclick = async () => {
    const text = el("setupText");
    try {
      await navigator.clipboard.writeText(text.value);
      text.hidden = true;
      copy.textContent = "已复制";
      setTimeout(() => { copy.textContent = "复制部署指令"; }, 1800);
    } catch {
      text.hidden = false;
      text.select();
    }
  };
  el("cancelRelay").onclick = restoreRelay;
  el("relayMode").onchange = el("relayInput").oninput = relayChoice;
  el("relayForm").onsubmit = e => {
    e.preventDefault();
    if (pending || !relayState || el("relayMode").disabled || el("enableRemote").disabled) return;
    const savedRelay = relayState.address;
    const network = el("relayForm").elements.network.value;
    if (network === "local") return act("local-only");
    let next;
    try {
      const url = new URL(network === "community" ?
        relayState.community : el("relayInput").value.trim());
      if (url.protocol !== "wss:" || url.username || url.password || url.hash || url.search ||
          !/^\/(community\/)?relay\/?$/.test(url.pathname)) throw Error();
      next = url.origin + url.pathname.replace(/\/$/, "");
    } catch { el("panelNote").textContent = "请填写 wss://域名/relay"; return; }
    if (relayState.up && next === savedRelay) return restoreRelay();
    if (savedRelay && next !== savedRelay &&
        !confirm("更换中继会断开原连接，清除手机配对、自动连接和公网管理授权，需重新扫码。继续吗？")) return restoreRelay();
    act("enable", { network, previous:savedRelay, relay:next });
  };
  const enter = () => {
    el("localGate").hidden = true;
    adminOnly = location.pathname === "/admin";
    if (adminOnly) return toggle(true);
    return connect({ local:true, token:token(), pairing:{ macDeviceId:"local", displayName:"本机" } }, true);
  };
  el("loginForm").onsubmit = async event => {
    event.preventDefault();
    el("signIn").disabled = true;
    try {
      if (!token()) {
        const result = await call("login", { key:el("keyInput").value.trim() });
        el("keyInput").value = "";
        sessionStorage.setItem(sessionKey,result.token);
      }
      await enter();
    } catch (error) { offline(error.message); }
    finally { el("signIn").disabled = false; }
  };
  if (token()) return enter();
  offline("首次启动时，管理密钥会显示在本机终端。");
}
