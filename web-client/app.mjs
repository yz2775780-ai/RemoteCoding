import { modelEffort } from "./model-effort.mjs";
import { threadMenu } from "./thread-menu.mjs";
import { showQuestions, isQuestion, showPlan } from "./activity.mjs";
import { installPreview } from "./preview.mjs";
import { createIdentity, relayEndpoint } from "./secure-transport.mjs";
import { Connection, deviceStore, handoffNotice } from "./connection.mjs";
import { decodeFile, scan, stopCamera } from "./scanner.mjs";
import { Timeline, activeTurn } from "./timeline.mjs";

const localMode = document.documentElement.dataset.local === "true";
let localUI;
const permissions = new Map([
  ["read-only", ["只读", "readOnly"]],
  ["workspace-write", ["工作区读写", "workspaceWrite"]],
  ["danger-full-access", ["完全访问", "dangerFullAccess"]],
]);
let currentAccess, threadAccess, turnAccess;
function followComputer(access) {
  currentAccess = permissions.has(access?.mode) ? access : {mode:"read-only"};
  threadAccess = {approvalPolicy:access ? "never" : "on-request", sandbox:currentAccess.mode};
  turnAccess = access ? {} : {approvalPolicy:"on-request", sandboxPolicy:{type:"readOnly"}};
}
function checkAccess(result) {
  if (result.approvalPolicy !== threadAccess.approvalPolicy ||
      result.sandbox?.type !== permissions.get(currentAccess.mode)[1]) {
    throw new Error("权限与电脑设置不一致，请更新电脑端并重新连接。");
  }
}

const el = id => document.getElementById(id);
const timeline = new Timeline(el("messages"), (itemId, offset) => {
  if (!link || !selected || engine !== "claude") throw Error("会话已切换");
  return link.request("claude/tool/detail", { threadId:selected.id, itemId, offset });
});

const offerKey = "remoteCoding.showOffer";
const showOffer = el("showOffer");
try { showOffer.checked = localStorage.getItem(offerKey) !== "false"; } catch {}
el("offer").hidden = !showOffer.checked;
showOffer.addEventListener("change", () => {
  el("offer").hidden = !showOffer.checked;
  try { localStorage.setItem(offerKey, String(showOffer.checked)); } catch {}
});
const closePreview = installPreview((method, params) => {
  if (!link || !selected?.cwd || selected.loading || selected.unavailable) throw Error("请先连接工作区");
  return link.request(method, { ...params, cwd:selected.cwd });
});
function clearExtras() {
  closePreview();
  showPlan();
  showQuestions();
}
const drafts = new Map();
const approvals = new Map();
const threads = new Map();
const effortLabels = {
  none:"关闭", minimal:"最低", low:"低", medium:"中", high:"高",
  xhigh:"超高", max:"最大", ultra:"极高", persistent:"持续",
};
let models = new Map();

function modelLabel(id) {
  if (/^deepseek-/i.test(id)) return id.replace(/^deepseek-/i, "DeepSeek ")
    .replace(/\[1m\]$/i, " · 1M").replace(/-(?=\w)/g, " ")
    .replace(/\b\w/g, letter => letter.toUpperCase());
  return id.replace(/^gpt-([\d.]+)-([a-z])/, (_, version, first) =>
    "GPT-" + version + " " + first.toUpperCase());
}

function effortKey(view) {
  return modelKey(view) + ".effort." + (view.override || view.runtimeModel || defaultModel);
}

function renderEffort() {
  const picker = el("effort");
  const id = selected.override || selected.runtimeModel || defaultModel;
  const info = modelState === "ready" ? models.get(id) : null;
  picker.replaceChildren();
  selected.effort = null;
  picker.hidden = !info?.levels.length;
  if (picker.hidden) return;
  for (const value of info.levels) picker.add(new Option(effortLabels[value] || value, value));
  let previous;
  try { previous = localStorage.getItem(effortKey(selected)); } catch {}
  const initial = selected.override ? info.initial : selected.runtimeEffort || info.initial;
  const value = [previous, initial, info.initial].find(level => info.levels.includes(level));
  if (!value) picker.prepend(new Option("默认", ""));
  picker.value = value || "";
  selected.effort = picker.value;
}

el("effort").onchange = event => {
  if (!selected || event.target.disabled) return;
  selected.effort = event.target.value;
  try { localStorage.setItem(effortKey(selected), selected.effort); }
  catch { showError("已选择，浏览器无法保存强度偏好。"); }
};
let engine = "codex";
let generation = 0;
let modelRequest = 0;
let modelState = "idle";
let defaultModel;
const engines = {assistant:"智能助手",codex:"Codex",claude:"Claude Code"};
let capabilities = {};
const engineName = () => engines[engine];
const rpc = method => engine === "codex" ? method : engine + "/" + method;
const threadKey = () => engine === "codex" ? "thread" : engine + "Thread";
const popup = el("engineMenu");
for (const id of ["engines","activePicker"]) el(id).onclick = event => {
  const rect = event.currentTarget.getBoundingClientRect();
  popup.style.setProperty("--x", Math.max(6,Math.min(rect.left,innerWidth-350))+"px");
  popup.style.setProperty("--y", Math.max(6,Math.min(rect.bottom+6,innerHeight-290))+"px");
};
const panel=el("providerPanel");
let editing, pollCenter, centerVersion=0;
const info=el("providerError");
function settings() {
  popup.hidePopover();
  info.textContent="";
  panel.showModal();
  showCenter();
  refreshCenter();
}
function showCenter() {
  editing=null;
  el("providerForm").reset();
  el("providerForm").hidden=true;
  el("centerList").hidden=false;
  el("centerTitle").textContent="引擎中心";
  const rows=el("engineRows");
  rows.replaceChildren();
  el("detected").textContent=(capabilities.available?.source==="AionCore"?"AionCore":"本机检测")+" · "+(localMode?"本机工作台":"已连接电脑");
  el("centerNote").textContent=localMode?"独立配置仅在工作台生效，原有 CLI 登录和会话会保留。":
    "切换使用电脑上的引擎。请在电脑本机的引擎中心配置服务和密钥。";
  for(const [name,label] of Object.entries(engines)) {
    const meta=capabilities.details?.[name]||{};
    const built=name==="assistant", installed=built || capabilities.available?.[name];
    const installing=meta.job==="installing";
    const card=document.createElement("section");
    card.className="engineCard "+name;
    card.classList.toggle("chosen",engine===name);
    card.innerHTML='<div class="engineIcon"></div><div class="engineCopy"><strong></strong><small></small></div><div class="engineActions"></div>';
    card.querySelector(".engineIcon").textContent={assistant:"✦",codex:"❯_",claude:"✳"}[name];
    card.querySelector("strong").textContent=label;
    card.querySelector("small").textContent=built?"内置 · "+(meta.custom?"已配置":"等待配置"):
      installing?"安装中，请稍候…":!installed?(meta.job==="failed"?"安装失败，请检查网络和 npm":"未安装"):
      [meta.warning?"检测异常":meta.version || "已检测",meta.custom?"独立配置":"系统配置"].join(" · ");
    function action(title,callback,disabled=false) {
      const button=document.createElement("button");
      button.type="button";button.textContent=title;button.disabled=disabled;
      button.onclick=callback;
      card.lastChild.append(button);
    }
    if(localMode && installed) action("配置",()=>configure(name));
    if(!installed) {
      const allowed=localMode||currentAccess.mode==="danger-full-access";
      action(installing?"安装中":!allowed?"电脑端安装":meta.job==="failed"?"重试安装":"一键安装",async e=>{
        e.currentTarget.disabled=true;
        try {
          info.textContent="";
          await link.request("web/install",{name});
          await refreshCenter();
        } catch(error) {info.textContent=error.message;showCenter();}
      },installing||!allowed);
    } else action(engine===name?"使用中":"切换",()=>{panel.close();switchEngine(name)},engine===name||!!selected?.busy);
    rows.append(card);
  }
}
async function refreshCenter() {
  const client=link, version=++centerVersion;
  clearTimeout(pollCenter);
  el("scanEngines").disabled=true;
  try {
    const result=await client.request("web/engines",{});
    if(client!==link || version!==centerVersion || !panel.open) return;
    Object.assign(capabilities,result);
    engineUI();
    if(!editing) showCenter();
    if(Object.values(result.details||{}).some(row=>row.job==="installing"))
      pollCenter=setTimeout(refreshCenter,1800);
  } catch(error) {info.textContent=error.message;}
  finally {if(version===centerVersion) el("scanEngines").disabled=false;}
}
function configure(name) {
  if(!localMode) return;
  editing=name;
  info.textContent="";
  el("centerTitle").textContent="配置"+(name==="assistant"?"":" ")+engines[name];
  el("centerList").hidden=true;
  const form=el("providerForm");
  form.hidden=false;
  form.elements.key.required=name!=="assistant";
  form.elements.key.placeholder=name==="assistant"?"免密本地服务可留空":"输入新的 API Key";
  el("serviceType").textContent={assistant:"OpenAI 兼容 · Chat Completions",codex:"OpenAI 兼容 · Responses",claude:"Anthropic 兼容 · Messages"}[name];
  form.elements.base.placeholder=name==="claude"?"https://api.anthropic.com":"https://…/v1";
  el("resetService").hidden=!capabilities.details?.[name]?.custom;
  el("resetService").textContent=name==="assistant"?"清除配置":"恢复系统配置";
  form.elements.base.focus();
}
async function saveEngine(reset) {
  const name=editing, client=link;
  if(!localMode || !name || !client) return;
  const values=reset?{reset:true}:Object.fromEntries(new FormData(el("providerForm")));
  el("providerFields").disabled=true;
  try {
    await client.request("web/configure",{...values,name});
    if(link!==client) return;
    if(capabilities.details?.[name]) capabilities.details[name].custom=!reset;
    panel.close();
    if(engine!==name) await switchEngine(name);
    else if(name==="assistant") {
      if(selected?.fresh) await loadModels(true);
      else {await loadModels(true);await newAssistant();}
    } else {
      sessionStorage.removeItem(threadKey());
      await switchEngine(name,true);
    }
  } catch(error) {info.textContent=error.message;}
  finally {el("providerFields").disabled=false;}
}
el("scanEngines").onclick=refreshCenter;
el("resetService").onclick=()=>{if(confirm("移除工作台中这项独立配置？原生 CLI 文件和历史会话将保留。")) saveEngine(true)};
el("cancelService").onclick=()=>{info.textContent="";showCenter();};
for(const id of ["engineSettings","listCenter","chatCenter"]) el(id).onclick=settings;
el("closeProvider").onclick=()=>panel.close();
panel.onclose=()=>{clearTimeout(pollCenter);centerVersion++;editing=null;el("providerForm").reset()};
el("providerForm").onsubmit=event=>{event.preventDefault();saveEngine(false)};
function engineUI() {
  document.documentElement.dataset.engine = engine;
  for (const name of Object.keys(engines)) {
    el(name).setAttribute("aria-pressed", String(engine === name));
    if (name !== "assistant") el(name).querySelector("small").textContent =
      capabilities.available?.[name] ? "已检测" : capabilities.available ? "未检测到" : "";
  }
  el("engines").textContent = el("activePicker").textContent = (engine==="assistant"?"✦ ":"") + engineName();
  el("prompt").placeholder = engine==="assistant" ? "输入你的需求…" : "给 " + engineName() + " 发消息…";
}

async function switchEngine(next,force=false) {
  if (!link || selected?.busy || (!force && engine===next)) return;
  sessionStorage.setItem("engine",next);
  menu.close();
  if (selected) drafts.set(selected.id, el("prompt").value);
  selected = null;
  timeline.reset({});
  showChat(false);
  threads.clear();
  nextCursor = null;
  el("more").hidden = true;
  el("search").value = el("prompt").value = "";
  el("alert").hidden = true;
  engine = next;
  engineUI();
  await restoreEngine();
}
for (const name of Object.keys(engines)) el(name).onclick = () => {
  popup.hidePopover();
  if (name!=="assistant" && capabilities.available?.[name]===false) return settings();
  switchEngine(name);
};
async function newAssistant() {
  const client = link, version = ++generation;
  try {
    const result = await client.request("assistant/thread/start",{});
    if (version!==generation || client!==link || engine!=="assistant") return;
    checkAccess(result);
    await openThread(result.thread,true);
  } catch(error) { if (client===link) showError(error); }
}
for (const button of el("welcome").querySelectorAll("button")) button.onclick=()=>{
  el("prompt").value=button.textContent+"：";
  el("prompt").focus();
  controls();
};

async function restoreEngine() {
  const version = ++generation;
  const last = sessionStorage.getItem(threadKey());
  loadModels();
  await loadThreads();
  if (engine==="assistant" && !last && !selected && generation===version && link) return newAssistant();
  if (link && generation === version && last && !selected && !modal.open) openThread(threads.get(last) || { id:last });
}

function modelKey(view) {
  return "remodex.model." + saved.pairing.macDeviceId + "." + view.id;
}

function displayModels() {
  if (!selected) return;
  el("configure").hidden=engine!=="assistant" || modelState!=="setup";
  const picker = el("model");
  const current = selected.override || selected.runtimeModel || defaultModel;
  picker.replaceChildren();
  if (modelState !== "ready") {
    picker.add(new Option(modelState==="setup" ? "待配置" : current || (modelState === "error" ? "读取失败" : "加载中…"), ""));
  } else {
    if (!current || !models.has(current)) {
      picker.add(new Option(current ? "请重新选择" : "电脑默认", ""));
    }
    for (const model of models.keys()) picker.add(new Option(modelLabel(model), model));
    picker.value = models.has(current) ? current : "";
  }
  renderEffort();
  const refresh = el("retryModels");
  const action = modelState === "error" ? "重试" : "刷新";
  refresh.hidden = modelState === "loading";
  refresh.textContent = action + " ↻";
  refresh.title = action + "模型目录";
  refresh.setAttribute("aria-label", refresh.title);
  controls();
}

async function codexModels(client) {
  const rows = [];
  const seen = new Set();
  let cursor = null;
  do {
    seen.add(cursor);
    const page = await client.request("model/list", { cursor, limit:50, includeHidden:false });
    rows.push(...(page.data || page.items || page.models || []));
    cursor = page.nextCursor;
  } while (cursor && !seen.has(cursor));
  return rows.filter(x => !x.hidden);
}

async function loadModels(refresh = false) {
  const client = link;
  const version = ++modelRequest;
  modelState = "loading";
  defaultModel = null;
  models.clear();
  displayModels();
  try {
    const external = engine !== "codex";
    const [page, native] = await Promise.all([
      external ? client.request(rpc("model/list"), { refresh }) :
        client.request("web/modelCatalog", { refresh }).catch(() => ({ source:"legacy", data:[] })),
      external ? [] : codexModels(client).catch(() => []),
    ]);
    if (client !== link || version !== modelRequest) return;
    const remote = ["gateway", "cache"].includes(page.source);
    const cli = new Map(native.map(item => [item.model || item.id, item]));
    const available = new Map();
    const rows = remote ? page.data : [...page.data, ...native];
    for (const item of rows) {
      const model = item.model || item.id;
      if (!model || item.hidden) continue;
      available.set(model, modelEffort(engine, item, cli.get(model)));
    }
    if (engine==="assistant") {
      capabilities.documents = page.documents===true;
      if (selected && !available.has(selected.runtimeModel)) selected.runtimeModel=null;
      el("configure").hidden=!!available.size;
      if (!available.size) { modelState="setup"; displayModels(); return; }
    }
    if (!available.size) throw Error("没有可用的模型，请检查电脑配置后刷新。");
    defaultModel = page.initial;
    models = available;
    modelState = "ready";
  } catch (error) {
    if (client !== link || version !== modelRequest) return;
    modelState = "error";
    showError(error);
  }
  displayModels();
}

el("retryModels").onclick = () => loadModels(true);
el("model").onchange = event => {
  if (!selected || event.target.disabled) return;
  selected.override = event.target.value;
  try {
    if (selected.override) localStorage.setItem(modelKey(selected), selected.override);
    else localStorage.removeItem(modelKey(selected));
  } catch { showError("已选择，浏览器无法保存模型偏好。"); }
  renderEffort();
  controls();
};
const modal = el("modal");
const workspace = el("workspace");
let db, saved, link, selected, nextCursor, submitDialog;
let catalogVersion = 0, refreshTimer;

let connecting = false;
let approvalId;
let retryTimer;
let retryCount = 0;

function showError(error) {
  const message = error.message || String(error);
  if (modal.open) el("validation").textContent = message;
  else if (workspace.hidden) el("notice").textContent = message;
  else {
    el("alert").hidden = false;
    el("alert").querySelector("span").textContent = message;
  }
}
el("alert").querySelector("button").onclick = () => el("alert").hidden = true;

function pairingView(message = "") {
  workspace.hidden = true;
  el("pair").hidden = false;
  el("greeting").textContent = saved ? "连接到 " + deviceName(saved) : "连接你的电脑";
  if (saved) el("instructions").textContent = new URL(saved.pairing.relay).host;
  else el("instructions").innerHTML = "在电脑管理面板开启远程访问<br>扫描配对二维码，继续你的开发会话。";
  el("notice").textContent = message;
  el("forget").hidden = !saved;
  el("reconnect").hidden = !saved;
  for (const button of el("pair").querySelectorAll("button")) button.disabled = connecting;
}

function deviceName(device) {
  return device.pairing.displayName || "电脑";
}

function dialog(title, hint, label, submit) {
  clearTimeout(retryTimer);
  submitDialog = submit;
  el("heading").textContent = title;
  el("hint").textContent = hint;
  el("validation").textContent = "";
  el("confirm").textContent = label;
  el("confirm").hidden = !submit;
  el("confirm").disabled = false;
  for (const id of ["json", "camera", "cwd"]) el(id).hidden = true;
  el("json").value = "";
  if (!modal.open) modal.showModal();
}
el("dismiss").onclick = () => modal.close();
modal.onclose = () => {
  submitDialog = null;
  stopCamera(el("camera"));
  el("json").value = "";
  el("hint").textContent = "";
};
el("entry").onsubmit = async event => {
  event.preventDefault();
  if (!submitDialog || el("confirm").disabled) return;
  const current = submitDialog;
  el("confirm").disabled = true;
  try { await current(); }
  catch (error) { showError(error); }
  finally { if (current === submitDialog) el("confirm").disabled = false; }
};

function inspect(raw) {
  stopCamera(el("camera"));
  el("camera").hidden = true;
  try {
    const { v, relay, sessionId, macDeviceId, macIdentityPublicKey, expiresAt, displayName } = JSON.parse(raw);
    const pairing = { v, relay, sessionId, macDeviceId, macIdentityPublicKey, expiresAt,
      displayName: typeof displayName === "string" ? displayName.slice(0, 100) : "" };
    const endpoint = relayEndpoint(pairing);
    const target = (pairing.displayName || "电脑") + "\n" + endpoint.host;
    dialog("确认连接", target + "\n\n执行权限由电脑本机管理面板设置。完全访问可执行命令和修改文件。连接成功后，其他手机会断开，但会保留配对。请勿分享配对码。", "连接这台电脑", async () => {
      const dialogAction = submitDialog;
      const identity = await createIdentity();
      if (!modal.open || submitDialog !== dialogAction) return;
      modal.close();
      await connect({ pairing, identity }, false);
    });
  } catch (error) {
    const text = error.message === "Pairing expired" ? "配对码已过期，请在电脑上重新生成。"
      : error.message.includes("WSS") ? "外网连接需要 wss:// 中继，请检查电脑的配置。"
      : "请使用 RemoteCoding V2 配对二维码或完整 JSON。";
    if (modal.open && !el("json").hidden) showError(text);
    else {
      modal.close();
      showError(text);
    }
  }
}
el("manual").onclick = () => {
  dialog("粘贴配对信息", "粘贴电脑生成的完整配对 JSON。", "核对设备", () => inspect(el("json").value));
  el("json").hidden = false;
  el("json").focus();
};
el("album").onclick = () => {
  clearTimeout(retryTimer);
  el("image").click();
};
el("image").onchange = async event => {
  const file = event.target.files[0];
  event.target.value = "";
  if (!file) return;
  try {
    const data = await decodeFile(file);
    if (data) inspect(data);
    else showError("未识别到二维码，请选择清晰完整的配对截图。");
  } catch { showError("无法读取图片，请选择 PNG 或 JPEG。"); }
};
el("scanButton").onclick = () => {
  dialog("扫描二维码", "将电脑终端里的配对二维码放在画面中央。");
  el("camera").hidden = false;
  scan(el("camera"), inspect, () => {
    modal.close();
    showError("无法使用相机，请检查权限或从相册导入。");
  });
};

function disconnected(reason, code) {
  clearTimeout(refreshTimer);
  refreshTimer = null;
  delete document.documentElement.dataset.engine;
  menu.close();
  clearExtras();
  const wasOnline = !workspace.hidden;
  if (code === 4003) sessionStorage.setItem("paused", "handoff");
  generation++;
  link = null;
  connecting = false;
  if (selected) drafts.set(selected.id, el("prompt").value);
  el("details").textContent = "";
  el("title").textContent = "";
  el("directory").textContent = "";
  el("device").textContent = "";
  el("cwd").value = "";
  selected = null;
  approvals.clear();
  threads.clear();
  timeline.reset({});
  el("threads").replaceChildren();
  el("prompt").value = "";
  el("alert").hidden = true;
  nextCursor = null;
  workspace.classList.remove("reading");
  modal.close();
  if (panel.open) panel.close();
  if (localMode) return localUI.offline(reason);
  const retry = code === 1006 && saved && retryCount < 3 && (wasOnline || retryCount);
  pairingView(retry ? "连接中断，正在重连…" : reason);
  if (retry) {
    retryTimer = setTimeout(() => {
      if (workspace.hidden && !modal.open && saved && !connecting) connect(saved, true, true);
    }, 1500 * 2 ** retryCount++);
  }
}
async function connect(device, trusted, automatic = false) {
  if (connecting || link) return;
  connecting = true;
  clearTimeout(retryTimer);
  if (!localMode) pairingView("正在建立加密连接…");
  const client = new Connection(onEvent, (reason, code) => {
    if (link === client) disconnected(reason, code);
  });
  link = client;
  try {
    await client.start(device, trusted, automatic);
    if (link !== client) return;
    sessionStorage.removeItem("paused");
    saved = device;
    connecting = false;
    retryCount = 0;
    el("pair").hidden = true;
    workspace.hidden = false;
    el("empty").hidden = false;
    el("device").textContent = deviceName(device);
    el("search").value = "";
    showChat(false);
    if (!trusted) {
      sessionStorage.removeItem("thread");
      sessionStorage.removeItem("assistantThread"); sessionStorage.removeItem("claudeThread");
      sessionStorage.removeItem("engine");
      drafts.clear();
    }
    try { if (!localMode) await db.save(device); }
    catch { showError("浏览器无法保存配对，关闭后需要重新扫码。"); }
    if (link !== client) return;
    el("engines").hidden = true;
    const nextCapabilities = await client.request("web/engines", {}).catch(() => ({}));
    if (link !== client) return;
    capabilities = nextCapabilities;
    followComputer(capabilities.access);
    const previous = sessionStorage.getItem("engine");
    el("assistant").hidden = !capabilities.assistant;
    el("engineSettings").hidden = !capabilities.center;
    el("claude").hidden = !capabilities.claude;
    engine = previous==="claude" && capabilities.claude ? "claude" :
      previous==="codex" && capabilities.available?.codex!==false ? "codex" :
      capabilities.assistant ? "assistant" : "codex";
    el("listCenter").hidden=el("chatCenter").hidden=!capabilities.center;
    el("engines").hidden = !capabilities.assistant && !capabilities.claude;
    engineUI();
    await restoreEngine();
  } catch (error) {
    if (link !== client) return;
    client.close(error.name === "NotSupportedError" ? "请升级浏览器以支持加密配对。" : error.message);
  }
}
el("reconnect").onclick = () => connect(saved, true);
el("disconnect").onclick = () => {
  sessionStorage.setItem("paused", "1");
  link?.close();
};
el("forget").onclick = () => dialog("忘记此设备？", "将从当前浏览器移除配对和草稿，下次需要重新扫码。", "确认移除", async () => {
  await db.forget();
  saved = null;
  drafts.clear();
  sessionStorage.removeItem("thread");
  sessionStorage.removeItem("assistantThread"); sessionStorage.removeItem("claudeThread");
  sessionStorage.removeItem("engine");
  modal.close();
  pairingView();
});

function title(thread) {
  return thread.name || thread.preview || "新会话";
}
const menu = threadMenu(async id => {
  const client = link;
  if (!client || !threads.has(id)) throw Error("连接或会话已变化，请刷新列表。");
  const {thread} = await client.request(rpc("thread/read"), {threadId:id, includeTurns:false});
  if (client !== link || thread?.id !== id || !threads.has(id)) throw Error("会话已变化，请刷新列表。");
  const view = selected?.id === id ? selected : null;
  if (thread.status?.type === "active" || view?.running || view?.loading || view?.busy ||
      [...approvals.values()].some(req => req.params.threadId === id)) {
    throw Error("会话正在运行或等待处理，请结束任务后再删除。");
  }
  await client.request(rpc("thread/delete"), {threadId:id});
  if (link === client) removeThread(id);
});

function removeThread(id) {
  menu.dismiss(id);
  drafts.delete(id);
  for (const [key, req] of approvals) if (req.params.threadId === id) approvals.delete(key);
  if (sessionStorage.getItem(threadKey()) === id) sessionStorage.removeItem(threadKey());
  if (selected?.id === id) {
    selected = null;
    timeline.reset({});
    el("prompt").value = "";
    showChat(false);
  }
  if (!threads.delete(id)) return;
  renderThreads();
  scheduleThreadRefresh();
}

function renderThreads() {
  const list = el("threads");
  const filter = el("search").value.trim().toLowerCase();
  list.replaceChildren();
  for (const thread of threads.values()) {
    if (!(title(thread) + " " + thread.cwd).toLowerCase().includes(filter)) continue;
    const button = document.createElement("button");
    button.setAttribute("aria-current", String(thread.id === selected?.id));
    const label = document.createElement("b");
    label.textContent = title(thread);
    const line = document.createElement("span");
    const project = document.createElement("small");
    project.textContent = thread.cwd?.split(/[\\/]/).filter(Boolean).pop() || "电脑";
    project.title = thread.cwd || "";
    const time = document.createElement("time");
    const pending = [...approvals.values()].some(request => request.params.threadId === thread.id);
    if (pending) time.textContent = "等待处理";
    else if (thread.status?.type === "active" || (selected?.id === thread.id && selected.running)) time.textContent = "运行中";
    else if (thread.updatedAt) time.textContent = new Date(thread.updatedAt * 1000).toLocaleDateString("zh-CN", { month:"short", day:"numeric" });
    line.append(project, time);
    button.append(label, line);
    menu.bind(button, thread.id);
    button.onclick = () => openThread(thread);
    list.append(button);
  }
  if (!list.childElementCount) {
    const p = document.createElement("p");
    p.textContent = filter ? "已加载的会话中没有匹配项" : "暂无会话，点击右上角 + 新建";
    list.append(p);
  }
  el("more").hidden = !nextCursor;
}
// Multiple notifications can report the same mutation. The user can still
// refresh immediately, and a delayed event cannot refresh a different engine.
function scheduleThreadRefresh() {
  if (refreshTimer != null) return;
  const client = link, source = engine;
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    if (client && client === link && source === engine) loadThreads();
  }, 100);
}
async function loadThreads(cursor = null) {
  clearTimeout(refreshTimer);
  refreshTimer = null;
  const version = ++catalogVersion;
  const client = link;
  el("more").disabled = true;
  el("refresh").disabled = true;
  if (!threads.size) el("threads").textContent = "正在读取会话…";
  try {
    const page = await client.request(rpc("thread/list"), {
      limit: 40, cursor, sortKey: "updated_at", modelProviders: [],
      sourceKinds: ["cli", "vscode", "appServer", "exec", "unknown"],
    });
    if (version !== catalogVersion || client !== link) return;
    if (!cursor) threads.clear();
    for (const thread of page.data || page.threads || page.items || []) threads.set(thread.id, thread);
    nextCursor = page.nextCursor;
    renderThreads();
  } catch (error) {
    if (client !== link || version !== catalogVersion) return;
    if (!threads.size) el("threads").textContent = "读取失败，点击刷新重试";
    showError(error);
  } finally {
    if (version === catalogVersion) el("more").disabled = el("refresh").disabled = false;
  }
}
el("refresh").onclick = () => loadThreads();
el("more").onclick = () => loadThreads(nextCursor);
el("search").oninput = renderThreads;
el("configure").onclick=()=>{settings();if(localMode) configure("assistant")};
el("new").onclick = () => {
  if (engine==="assistant" && !capabilities.documents) return newAssistant();
  const client = link;
  dialog("新建会话", "确认 " + engineName() + " 要使用的电脑项目目录。", "创建会话", async () => {
    const cwd = el("cwd").value.trim();
    if (!cwd.startsWith("/") && !/^[A-Za-z]:[\\/]/.test(cwd)) throw new Error("请输入项目的完整绝对路径。");
    const result = await client.request(rpc("thread/start"), { cwd, ...threadAccess });
    checkAccess(result);
    const { thread } = result;
    if (client !== link) return;
    modal.close();
    if(engine!=="assistant") threads.set(thread.id, thread);
    openThread(thread, true, result.model, result.reasoningEffort);
  });
  el("cwd").hidden = false;
  el("cwd").value = currentAccess.workspace || selected?.cwd || threads.values().next().value?.cwd || capabilities.defaultDirectory || "";
  el("cwd").focus();
};
function showChat(visible) {
  clearExtras();
  if (!visible) el("assistant").disabled = el("codex").disabled = el("claude").disabled = false;
  workspace.classList.toggle("reading", visible);
  el("engineBar").hidden=!visible || el("engines").hidden;
  el("welcome").hidden=true;
  el("empty").hidden = visible;
  for (const id of ["chatHead", "history", "bottom"]) el(id).hidden = !visible;
}
function fitInput() {
  const input = el("prompt");
  input.style.height = "auto";
  input.style.height = input.scrollHeight + "px";
}
function controls() {
  if (!selected) return;
  const { loading, running, busy, unavailable } = selected;
  el("engineBar").hidden = el("engines").hidden;
  const documents = engine==="assistant" && capabilities.documents;
  el("attachText").hidden=!documents;
  el("attachText").disabled=loading || running || busy || unavailable || modelState!=="ready";
  el("attachment").hidden=!documents || !selected.attachment;
  el("attachment").disabled=busy;
  el("attachment").textContent=selected.attachment ? "随消息发送 · "+selected.attachment.name+"  ×" : "";
  const welcome = engine==="assistant" && selected.fresh && !loading && !running && !busy;
  el("welcome").hidden=!welcome;
  el("history").hidden=!!welcome;
  const chosen = selected.override || selected.runtimeModel || defaultModel;
  const missing = modelState !== "ready" || (chosen && !models.has(chosen));
  el("retryModels").disabled = busy || running;
  el("assistant").disabled = el("codex").disabled = el("claude").disabled = !!busy;
  el("model").disabled = loading || unavailable || running || busy || modelState !== "ready";
  el("effort").disabled = el("model").disabled;
  el("send").hidden = !busy && running;
  el("stop").hidden = !running || busy;
  el("send").disabled = loading || unavailable || busy || running || missing || !el("prompt").value.trim();
  el("prompt").disabled = loading || unavailable;
  el("reload").disabled = loading || busy || (engine==="assistant" && selected.fresh);
  el("activity").textContent = loading ? "正在读取历史…" : unavailable ? "请重新读取会话"
    : running && !selected.turnId ? "正在同步任务…" : engine==="assistant" && !documents ? "文本对话" : permissions.get(currentAccess.mode)[0];
  renderApproval();
}
function applyEvent(method, params) {
  if (method === "turn/plan/updated" && selected.running && (!selected.turnId || params.turnId === selected.turnId)) {
    showPlan(params.plan);
  }
  if (method === "turn/started") { selected.fresh=false; showPlan(); }
  if (method === "turn/started") {
    selected.running = true;
    selected.turnId = params.turn?.id || params.turnId;
  }
  if (method === "turn/completed") {
    const finished = params.turn?.id || params.turnId;
    if (selected.turnId && finished && selected.turnId !== finished) return;
    showPlan();
    selected.completedTurn = finished;
    selected.running = false;
    selected.turnId = null;
    if (params.turn?.error) showError(params.turn.error.message);
  }
  timeline.apply(method, params);
  if (method.startsWith("turn/")) controls();
}
function onEvent(packet) {
  const { method, params = {}, id } = packet;
  if (method === "web/engineStopped") return link?.close("电脑执行进程已退出，请重新连接。");
  if (method === "web/catalogChanged") {
    if (engine === (params.assistant ? "assistant" : params.claude ? "claude" : "codex")) scheduleThreadRefresh();
    return;
  }
  if (id != null) {
    if ((isQuestion(method) && Array.isArray(params.questions) && params.questions.length) || ["item/commandExecution/requestApproval", "item/fileChange/requestApproval"].includes(method)) {
      approvals.set(id, packet);
      renderThreads();
      renderApproval();
      if (!workspace.hidden && selected?.id !== params.threadId) showError("另一个会话正在等待处理，请返回列表查看。");
    } else {
      link.send({ id, error: { code:-32601, message:"Unsupported web client request" } }).catch(showError);
      showError("此操作需要在电脑上处理。");
    }
    return;
  }
  if ((method === "turn/started" || method === "turn/completed") &&
      params.threadId && !params.remodexReplayedEvent &&
      engine === (params.threadId.startsWith("assistant:") ? "assistant" : params.threadId.startsWith("claude:") ? "claude" : "codex")) {
    const row = threads.get(params.threadId);
    if (method === "turn/started" && row) {
      row.status = {type:"active"};
      renderThreads();
    } else scheduleThreadRefresh();
  }
  if (method === "thread/deleted" && params.threadId) return removeThread(params.threadId);
  if (method === "serverRequest/resolved" || method === "turn/completed") {
    for (const [key, request] of approvals) {
      if (method === "serverRequest/resolved" ? key === params.requestId
          : request.params.threadId === params.threadId && request.params.turnId === params.turn?.id) {
        approvals.delete(key);
      }
    }
    renderApproval();
    renderThreads();
  }
  if (params.remodexReplayedEvent || !selected || params.threadId !== selected.id) return;
  if (selected.loading) selected.events.push(packet);
  else applyEvent(method, params);
}
function renderApproval() {
  const request = [...approvals.values()].find(entry => entry.params.threadId === selected?.id);
  approvalId = request?.id;
  const ready = request && !selected.loading && !selected.unavailable;
  const question = ready && isQuestion(request.method);
  timeline.waiting(ready ? (question ? "等待你的回答" : "等待你的确认") : "");
  el("approval").hidden = !ready || question;
  showQuestions(question ? request : null, async result => {
    if (approvals.get(request.id) !== request || selected?.id !== request.params.threadId) return;
    await link.send({ id:request.id, result });
    if (approvals.get(request.id) === request) approvals.delete(request.id);
    renderApproval();
    renderThreads();
  }, showError);
  if (!ready || question) return;
  const { command, reason, cwd, grantRoot } = request.params;
  el("approvalTitle").textContent = command ? "允许执行命令？" : "允许修改文件？";
  el("details").textContent = [cwd || selected.cwd, command || grantRoot, reason].filter(Boolean).join("\n");
}
async function decide(decision) {
  const request = approvals.get(approvalId);
  if (!request || isQuestion(request.method) || request.params.threadId !== selected?.id || selected.loading || selected.unavailable) return;
  el("approve").disabled = el("reject").disabled = true;
  try {
    await link.send({ id: request.id, result: { decision } });
    if (approvals.get(request.id) === request) approvals.delete(request.id);
    renderApproval();
    renderThreads();
  } catch (error) { showError(error); }
  finally { el("approve").disabled = el("reject").disabled = false; }
}
el("approve").onclick = () => decide("accept");
el("reject").onclick = () => decide("decline");

async function openThread(thread, fresh = false, runtimeModel = null, runtimeEffort = null) {
  if (selected) drafts.set(selected.id, el("prompt").value);
  const view = selected = { fresh, id: thread.id, cwd: thread.cwd, events: [], loading:true, busy:false };
  view.runtimeEffort = runtimeEffort;
  view.runtimeModel = runtimeModel || thread.model;
  try { view.override = engine==="assistant" ? null : localStorage.getItem(modelKey(view)); }
  catch { view.override = null; }
  displayModels();
  if (fresh && engine==="assistant") sessionStorage.removeItem(threadKey());
  else sessionStorage.setItem(threadKey(), view.id);
  showChat(true);
  timeline.reset({});
  el("title").textContent = fresh && engine==="assistant" ? "RemoteCoding" : title(thread);
  el("directory").textContent = thread.cwd || "";
  el("prompt").value = drafts.get(view.id) || "";
  fitInput();
  controls();
  renderThreads();
  try {
    let snapshot = thread;
    if (!fresh) {
      const result = await link.request(rpc("thread/resume"), { threadId: thread.id, ...threadAccess });
      checkAccess(result);
      if (selected !== view) return;
      view.runtimeEffort = result.reasoningEffort;
      view.runtimeModel = result.model || view.runtimeModel;
      snapshot = result.thread;
      if (!snapshot?.turns?.length && engine !== "claude") {
        snapshot = (await link.request(rpc("thread/read"), { threadId: thread.id, includeTurns:true })).thread;
      }
    }
    if (selected !== view) return;
    view.cwd = snapshot.cwd || view.cwd;
    el("title").textContent = fresh && engine==="assistant" ? "RemoteCoding" : title(snapshot);
    el("directory").textContent = view.cwd || "";
    timeline.reset(snapshot);
    const current = activeTurn(snapshot);
    view.running = !!current || snapshot.status?.type === "active";
    view.turnId = current?.id;
    for (const [id, request] of approvals) {
      if (request.params.threadId !== view.id || !request.params.turnId) continue;
      const turn = snapshot.turns?.find(item => item.id === request.params.turnId);
      if (turn && turn.status !== "inProgress") approvals.delete(id);
    }
    view.loading = false;
    for (const packet of view.events) applyEvent(packet.method, packet.params);
    view.events = [];
  } catch (error) {
    if (selected !== view) return;
    view.loading = false;
    view.unavailable = true;
    showError(error);
  }
  displayModels();
}
el("return").onclick = () => {
  drafts.set(selected.id, el("prompt").value);
  selected = null;
  sessionStorage.removeItem(threadKey());
  showChat(false);
  renderThreads();
};
el("reload").onclick = () => openThread(threads.get(selected.id) || selected);
el("prompt").oninput = () => { fitInput(); controls(); };
el("prompt").onkeydown = event => {
  if (event.key === "Enter" && !event.isComposing && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    el("composer").requestSubmit();
  }
};
el("attachText").onclick=()=>el("documentInput").click();
el("attachment").onclick=()=>{ if(selected) { delete selected.attachment; controls(); } };
el("documentInput").onchange=async event=>{
  const view=selected;
  const file=event.target.files[0];
  event.target.value="";
  if (!file || !view || engine!=="assistant") return;
  try {
    if (file.size>65536 || !file.size) throw Error();
    const text=new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
    if (!text.trim() || text.includes("\0")) throw Error();
    if (view!==selected || view.busy || view.running) return;
    view.attachment={name:file.name,text};
    controls();
  } catch { showError("请选择不超过 64 KB 的非空 UTF-8 文本。"); }
};
el("composer").onsubmit = async event => {
  event.preventDefault();
  const view = selected;
  const original = el("prompt").value;
  const model = view?.override || (engine !== "codex" ? defaultModel : null);
  if (!view || view.running || view.busy || el("send").disabled) return;
  view.busy = true;
  timeline.pending();
  controls();
  try {
    const result = await link.request(rpc("turn/start"), {
      ...(engine==="assistant" && view.attachment ? {document:view.attachment.text} : {}),
      threadId: view.id, remodexRuntimeSettingsVersion: 2,
      ...(model ? { model } : {}),
      ...(view.effort ? { effort: view.effort } : {}),
      ...turnAccess,
      input: [{ type:"text", text:original.trim(), text_elements:[] }],
    });
    if (selected !== view) return;
    delete view.attachment;
    if (engine==="assistant") { sessionStorage.setItem(threadKey(),view.id); scheduleThreadRefresh(); }
    if (el("prompt").value === original) {
      el("prompt").value = "";
      drafts.delete(view.id);
      fitInput();
    }
    if (result.turn?.status === "inProgress" && result.turn.id !== view.completedTurn) {
      view.running = true;
      view.turnId = result.turn.id;
      timeline.start(result.turn);
    } else if (!view.running) timeline.reject();
  } catch (error) {
    if (selected === view) { if (!view.running) timeline.reject(); showError(error); }
  } finally {
    view.busy = false;
    if (selected === view) controls();
  }
};
el("stop").onclick = async () => {
  const view = selected;
  view.busy = true;
  controls();
  try {
    if (!view.turnId) {
      const { thread } = await link.request(rpc("thread/read"), { threadId:view.id, includeTurns:true });
      if (view !== selected || !view.running) return;
      view.turnId = activeTurn(thread)?.id;
    }
    if (!view.turnId) throw new Error("找不到运行中的任务，请刷新会话。");
    await link.request(rpc("turn/interrupt"), { threadId:view.id, turnId:view.turnId });
  } catch (error) { if (selected === view) showError(error); }
  finally {
    view.busy = false;
    if (selected === view) controls();
  }
};
// iOS can shrink only the visual viewport when the software keyboard opens.
function fitViewport() {
  const viewport = window.visualViewport;
  if (!viewport || viewport.scale !== 1) return;
  workspace.style.height = viewport.height + "px";
  workspace.style.top = viewport.offsetTop + "px";
}
window.visualViewport?.addEventListener("resize", fitViewport);
window.visualViewport?.addEventListener("scroll", fitViewport);
fitViewport();
document.addEventListener("visibilitychange", () => {
  if (document.hidden && !el("camera").hidden) modal.close();
});
window.addEventListener("pagehide", () => {
  clearTimeout(retryTimer);
  stopCamera(el("camera"));
  link?.close();
});
window.addEventListener("pageshow", e => {
  if (e.persisted && saved && !link && !modal.open && !sessionStorage.getItem("paused")) connect(saved, true, true);
});

try {
  if (!window.isSecureContext) throw new Error("请使用 HTTPS 或本机地址打开。");
  if (localMode) {
    localUI = await import("./local.mjs");
    await localUI.initLocal(connect);
  } else {
    db = await deviceStore();
    saved = await db.read();
    if (saved && !modal.open && !sessionStorage.getItem("paused")) await connect(saved, true, true);
    else if (saved) pairingView(sessionStorage.getItem("paused") === "handoff" ? handoffNotice : "");
  }
} catch (error) {
  showError(error);
}
