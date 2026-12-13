// Workbench engine registry. Never take executable paths or endpoints from relay RPCs.
const aion = require("./aion-runtime.cjs");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { randomUUID, createHash } = require("node:crypto");
const { confirmed, project } = require("../phodex-bridge/src/workbench-access");
const { resolveBundledCodexCommand, resolveCodexAppPath } = require("../phodex-bridge/src/codex-desktop-app");

function locate(tool) {
  const suffix = process.platform === "win32" ? [".exe",".cmd"] : [""];
  for (const dir of (process.env.PATH || "").split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    for (const ext of suffix) {
      try {
        const file = path.join(dir,tool+ext);
        fs.accessSync(file,fs.constants.X_OK);
        if (fs.statSync(file).isFile()) return file;
      } catch { /* Continue through PATH. */ }
    }
  }
}
function installed(tool) {
  return Boolean(locate(tool));
}

function hasCodex() {
  return installed("codex") || !!resolveBundledCodexCommand(resolveCodexAppPath({}));
}
function discover(dir) {
  const native = {codex:hasCodex(),
    claude:installed("claude")};
  const binary = process.env.RC_AIONCORE || locate("aioncore");
  if (!binary || !path.isAbsolute(binary)) return Promise.resolve(native);
  return new Promise(resolve => {
    execFile(binary,["--data-dir",path.join(dir,"core"),"doctor"],
      {timeout:5000,windowsHide:true,env:{PATH:process.env.PATH,HOME:process.env.HOME,SystemRoot:process.env.SystemRoot}},
      (err,output) => {
        if (!err) native.source="AionCore";
        if (!err) for (const line of output.split("\n")) {
          const match = line.match(/^\S+\s+(codex|claude|gemini|opencode)\s+Builtin\s+(available|missing)\s/);
          if (match) native[match[1]] ||= match[2] === "available";
        }
        resolve(native);
      });
  });
}

function provider({base,key,model}) {
  const url = new URL(base);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol==="https:" || (url.protocol==="http:" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname))) ||
      typeof key !== "string" || /[\r\n]/.test(key) || typeof model !== "string" || !/^[\w./:+@-]{1,150}$/.test(model)) throw Error("配置无效");
  return {base:url.href.replace(/\/+$/,""), key, model};
}

function assistant(dir, access, emit) {
  const folder = path.join(dir,"assistant");
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const active = new Map();
  const drafts = new Map();
  function directory(value) {
    const dir=value || access.workspace || require("node:os").homedir();
    if(typeof dir!=="string" || !path.isAbsolute(dir)) throw Error("项目目录无效");
    const real=project(access,fs.realpathSync(dir));
    if(!fs.statSync(real).isDirectory()) throw Error("项目目录不存在");
    return real;
  }
  const valid = id => typeof id === "string" && /^assistant:[a-f0-9-]{36}$/.test(id);
  const file = id => path.join(folder,id.slice(10)+".json");
  function config() {
    try { return provider(JSON.parse(fs.readFileSync(path.join(dir,"assistant.json"),"utf8"))); }
    catch { return null; }
  }
  function save(thread) {
    const target = file(thread.id);
    const tmp = target+"."+randomUUID();
    fs.writeFileSync(tmp,JSON.stringify(thread),{mode:0o600,flag:"wx"});
    try { fs.renameSync(tmp,target); } finally { fs.rmSync(tmp,{force:true}); }
  }
  function read(id) {
    if (!valid(id)) throw Error();
    const thread = active.get(id)?.thread || JSON.parse(fs.readFileSync(file(id),"utf8"));
    if (thread.id !== id) throw Error();
    if (!active.has(id)) for (const turn of thread.turns) {
      if (turn.status==="inProgress") turn.status="interrupted";
    }
    return thread;
  }
  async function run(thread,turn,controller,cfg,binary,document) {
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(600000)]);
    const send = (method,extra) => emit({method,params:{threadId:thread.id,turnId:turn.id,...extra}});
    send("turn/started",{turn});
    send("item/completed",{item:turn.items[0]});
    try {
      const messages = thread.turns.slice(-12).filter(t=>t===turn || t.status==="completed")
        .flatMap(t=>t.items.filter(i=>["userMessage","agentMessage"].includes(i.type)).map(i=>i.type==="userMessage" ? {role:"user",content:i.content[0].text} : {role:"assistant",content:i.text}));
      if (binary) {
        await aion.execute({binary,cfg,signal,turn,messages,document,send,access,project:thread.cwd});
        turn.status="completed";
        return;
      }
      messages.unshift({role:"system",content:"你是文本助手，不能访问电脑或执行操作。需要文件时请用户粘贴内容。"});
      const response = await fetch(cfg.base+"/chat/completions",{method:"POST",redirect:"error",signal,
        headers:{"Content-Type":"application/json",...(cfg.key ? {Authorization:"Bearer "+cfg.key} : {})},
        body:JSON.stringify({model:cfg.model,messages,stream:false})});
      if (!response.ok) throw Error();
      const text = (await response.json()).choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim() || text.length>60000 || signal.aborted) throw Error();
      const item = {id:randomUUID(),type:"agentMessage",text};
      turn.items.push(item);
      turn.status = "completed";
      send("item/completed",{item});
    } catch {
      turn.status = controller.signal.aborted ? "interrupted" : "failed";
      if (turn.status==="failed") turn.error={message:"助手请求失败，请核对电脑上的模型、额度与服务配置。"};
    } finally {
      turn.completedAt = Date.now();
      active.delete(thread.id);
      try { save(thread); } catch { turn.error={message:"无法保存本次对话。"}; }
      send("turn/completed",{turn});
    }
  }
  function handle(method,p={}) {
    const cfg = config();
    const id = p.threadId;
    if (method==="model/list") return {documents:!!aion.executable(),initial:cfg?.model,data:cfg ? [{model:cfg.model}] : []};
    if (method==="thread/list") {
      const data = fs.readdirSync(folder).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n)).flatMap(n=>{
        try {
          const t=read("assistant:"+n.slice(0,-5));
          return [{id:t.id,preview:t.preview,updatedAt:t.updatedAt,cwd:t.cwd||"",status:{type:active.has(t.id)?"active":"idle"}}];
        } catch { return []; }
      }).sort((a,b)=>b.updatedAt-a.updatedAt);
      const start = Number.isSafeInteger(p.cursor) && p.cursor>0 ? p.cursor : 0;
      return {data:data.slice(start,start+40),nextCursor:data.length>start+40 ? start+40 : null};
    }
    if (method==="thread/start") {
      const thread={id:"assistant:"+randomUUID(),cwd:directory(p.cwd),turns:[]};
      if(drafts.size>=100) drafts.delete(drafts.keys().next().value);
      drafts.set(thread.id,thread);
      return {...confirmed(access),thread};
    }
    if (!valid(id)) throw Error();
    if (method==="turn/interrupt") {
      const task=active.get(id);
      if (!task || task.turn.id!==p.turnId) throw Error();
      task.controller.abort();
      return {};
    }
    if (method==="thread/delete" && !active.has(id)) { fs.unlinkSync(file(id)); return {}; }
    if (["thread/resume","thread/read"].includes(method)) {
      const thread=read(id);
      return {...confirmed(access),thread:p.includeTurns===false ? {...thread,turns:[]} : thread};
    }
    if (method!=="turn/start" || !cfg || (p.model && cfg.model!==p.model) || active.has(id) || active.size>=4) throw Error();
    const binary=aion.executable();
    const document=p.document;
    if (document!==undefined && (!binary || typeof document!=="string" || !document.trim() ||
        document.includes("\0") || Buffer.byteLength(document)>65536)) throw Error("附件无效或电脑缺少助手运行时。");
    const text=p.input.map(i=>i.text).join("\n").trim();
    if (!text || text.length>32000) throw Error();
    const thread=fs.existsSync(file(id)) ? read(id) : drafts.get(id);
    if(!thread) throw Error("此会话尚未创建，请新建会话");
    thread.cwd=directory(thread.cwd);
    thread.preview ||= text.slice(0,60);
    const destination=createHash("sha256").update(cfg.base).digest("hex");
    if (thread.destination && thread.destination!==destination) throw Error("服务地址已更换，请新建会话。");
    thread.destination=destination;
    thread.updatedAt=Math.floor(Date.now()/1000);
    const turn={id:randomUUID(),startedAt:Date.now(),status:"inProgress",
      items:[{id:randomUUID(),type:"userMessage",content:[{type:"text",text:document ? "〔附加文本〕\n"+text : text}]}]};
    thread.turns.push(turn);
    const controller=new AbortController();
    save(thread);
    drafts.delete(id);
    active.set(id,{thread,turn,controller});
    setImmediate(()=>run(thread,turn,controller,cfg,binary,document));
    return {turn};
  }
  return {handle,
    stop:()=>{for(const task of active.values()) task.controller.abort();}};
}
module.exports={locate,installed,discover,assistant,provider};
