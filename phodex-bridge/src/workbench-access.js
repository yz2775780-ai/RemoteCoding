// Modified by RemoteCoding contributors. See NOTICE.
// Authoritative policy for the local workbench and its paired clients.
const fs = require("node:fs");
const path = require("node:path");
const { homedir } = require("node:os");

const types = {
  "read-only":"readOnly",
  "workspace-write":"workspaceWrite",
  "danger-full-access":"dangerFullAccess",
};
function policy(value) {
  const mode = value?.mode;
  if (typeof mode !== "string" || !Object.hasOwn(types, mode)) throw Error("无效的执行权限");
  if (mode !== "workspace-write") return {mode};
  const supplied = value.workspace;
  if (typeof supplied !== "string" || !path.isAbsolute(supplied)) throw Error("请指定工作区绝对路径");
  const workspace = fs.realpathSync(supplied);
  if (!fs.statSync(workspace).isDirectory() || path.dirname(workspace) === workspace ||
      inside(workspace, fs.realpathSync(homedir()))) throw Error("请指定具体的项目文件夹");
  return {mode,workspace};
}
function inside(root, file) {
  const rel = path.relative(root,file);
  return !path.isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + path.sep);
}
function safePolicy(value) {
  try { return policy(value); } catch { return {mode:"read-only"}; }
}
function confirmed(access) {
  return {approvalPolicy:"never", sandbox:{type:types[access.mode]}};
}
function project(access, cwd) {
  if (!access.workspace) return cwd;
  const real = fs.realpathSync(cwd);
  if (!inside(access.workspace,real) || !fs.statSync(real).isDirectory()) throw Error("项目目录超出电脑授权范围");
  return real;
}
function writeAllowed(root, cwd, file) {
  try {
    if (typeof file !== "string" || !file || !root) return false;
    if (fs.realpathSync(root)!==root) return false;
    const target = path.resolve(cwd,file);
    if (!inside(root,target)) return false;
    // Deny links, junctions and multiply linked files rather than following them.
    let cursor = root;
    for (const piece of path.relative(root,target).split(path.sep)) {
      if (/^(\.git|\.codex|\.claude|\.rc-free|\.remotecoding|\.ssh)$/i.test(piece) || piece.includes(":")) return false;
      cursor = path.join(cursor,piece);
      const st = fs.lstatSync(cursor,{throwIfNoEntry:false});
      if (!st) continue;
      if (st.isSymbolicLink() || (!st.isDirectory() && (!st.isFile() || st.nlink !== 1))) return false;
    }
    return true;
  } catch { return false; }
}
function claudeOptions(access, cwd) {
  if (access.mode === "danger-full-access") {
    return {permissionMode:"bypassPermissions",allowDangerouslySkipPermissions:true,settingSources:["user"]};
  }
  cwd = project(access,cwd);
  const read = ["Read","Glob","Grep"];
  const edit = ["Edit","Write"];
  const tools = access.workspace ? [...read,...edit] : read;
  const check = async ({tool_name,tool_input}) => {
    const ok = read.includes(tool_name) || (edit.includes(tool_name) &&
      writeAllowed(access.workspace,cwd,tool_input?.file_path));
    return {hookSpecificOutput:{hookEventName:"PreToolUse",permissionDecision:ok ? "allow" : "deny",
      permissionDecisionReason:ok ? "电脑已授权" : "电脑未授权此工具或写入路径"}};
  };
  return {permissionMode:"dontAsk",tools,strictMcpConfig:true,settingSources:[],
    hooks:{PreToolUse:[{hooks:[check]}]}};
}

const fields = new Map([
  ["initialize",["clientInfo","capabilities"]],["initialized",[]],
  ["web/engines",[]],["web/modelCatalog",["refresh"]],["model/list",["cursor","limit","includeHidden","refresh"]],
  ["thread/list",["cursor","limit","sortKey","modelProviders","sourceKinds"]],
  ["thread/read",["threadId","includeTurns"]],["thread/delete",["threadId"]],
  ["thread/start",["cwd"]],["thread/resume",["threadId"]],
  ["turn/start",["threadId","model","effort","input","remodexRuntimeSettingsVersion"]],
  ["turn/interrupt",["turnId","threadId"]],["tool/detail",["threadId","itemId","offset"]],
  ["workspace/readImage",["cwd","path","documentPreview"]],
  ["workspace/readFile",["cwd","path","documentPreview"]],
]);
function createGate(access) {
  const questions = new Set();
  const pending = new Set();
  const verified = new Set();
  function observe(msg) {
    if (msg?.id == null) return;
    if (["item/tool/requestUserInput","tool/requestUserInput"].includes(msg.method)) {
      if (questions.size >= 256) questions.clear();
      questions.add(msg.id);
    }
    if (msg.method || !pending.delete(msg.id)) return;
    const result = msg.result;
    if (result?.approvalPolicy === "never" && result.sandbox?.type === types[access.mode] && result.thread?.id) {
      verified.add(result.thread.id);
    }
  }
  function authorize(raw) {
    const msg = JSON.parse(raw);
    const {id,method,params={}} = msg;
    if (typeof method !== "string") {
      if (!questions.delete(id) || !msg.result?.answers) throw Error("电脑未授权该响应");
      return JSON.stringify({id,result:{answers:msg.result.answers}});
    }
    const assistant = method.startsWith("assistant/");
    const claude = method.startsWith("claude/");
    const name = assistant ? method.slice(10) : claude ? method.slice(7) : method;
    if (!fields.has(name) || !params || typeof params !== "object") throw Error("电脑未授权该操作");
    const clean = Object.fromEntries(fields.get(name).filter(k=>Object.hasOwn(params,k)).map(k=>[k,params[k]]));
    if (name === "thread/start" || name === "thread/resume") {
      if (!assistant && name === "thread/start") clean.cwd = project(access,clean.cwd);
      if (!claude && !assistant) {
        if (access.workspace) clean.cwd = access.workspace;
        clean.sandbox = access.mode;
        clean.approvalPolicy = "never";
        if (pending.size >= 256) pending.clear();
        pending.add(id);
      }
    }
    if (name === "turn/start") {
      if (assistant && Object.hasOwn(params,"document")) clean.document=params.document;
      if (!Array.isArray(clean.input) || !clean.input.every(x=>x?.type==="text" && typeof x.text==="string")) {
        throw Error("仅支持文本输入");
      }
      clean.input = clean.input.map(({text})=>({type:"text",text,text_elements:[]}));
      if (!claude && !assistant) {
        if (!verified.has(clean.threadId)) throw Error("请先重新打开会话，确认电脑权限");
        clean.approvalPolicy = "never";
        clean.sandboxPolicy = confirmed(access).sandbox;
        if (access.workspace) {
          clean.cwd = access.workspace;
          Object.assign(clean.sandboxPolicy,{writableRoots:[access.workspace],networkAccess:false,
            excludeTmpdirEnvVar:true,excludeSlashTmp:true});
        }
      }
    }
    return JSON.stringify({id,method,params:clean});
  }
  return {authorize,observe};
}
module.exports = { writeAllowed, policy, safePolicy, confirmed, project, claudeOptions, createGate };
