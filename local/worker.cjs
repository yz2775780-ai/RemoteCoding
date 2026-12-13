// The parent owns authentication. Only local WebSocket connections get the local flag.
const {startBridge}=require("../phodex-bridge/src/bridge");
const {fork}=require("node:child_process");
const {randomUUID}=require("node:crypto");
const {sharedEngine}=require("./shared.cjs");
const {assistant}=require("./engines.cjs");
const {manager}=require("./manager.cjs");
const rules=require("../phodex-bridge/src/workbench-access");
const {createCatalog,readProvider}=require("../phodex-bridge/src/model-catalog");
const {createClaudeRuntime}=require("../phodex-bridge/src/claude-runtime");
const send=packet=>{if(process.connected) process.send(packet)};
const access=rules.safePolicy(JSON.parse(process.argv[3] || "{}"));
const dir=process.env.REMODEX_DEVICE_STATE_DIR;
const role=process.argv[2];
function lifecycle(receive,stop) {
  let closing=false;
  function shutdown() {
    if(closing) return;
    closing=true;
    stop();
    setTimeout(()=>process.exit(),800).unref();
  }
  process.on("disconnect",shutdown);
  process.on("message",msg=>{if(msg.stop) shutdown(); else if(!closing) receive(msg);});
}

function relay() {
  let phone;
  const bridge=startBridge({
    printPairingQr:false,
    onDeviceConnected(device) {phone=device?randomUUID():null;send({device,phone});},
    onRemoteRequest:payload=>{if(phone) send({client:phone,payload});},
    onPairingSession:({pairingPayload})=>send({pairingPayload}),
    onBridgeStatus:status=>{
      send({status:status.connectionStatus});
      if(status.state==="error") setImmediate(()=>process.exit(1));
    }
  });
  lifecycle(msg=>{if(phone && phone===msg.client) bridge.sendRemote(msg.payload)},()=>bridge.stop());
}
function codexWorker() {
  const bridge=startBridge({printPairingQr:false,workbenchAccess:access,onLocalReply:payload=>send({payload})});
  lifecycle(msg=>bridge.receiveLocal(msg.payload),()=>bridge.stop());
}

// The native app-server is needed only for Codex requests. Its failure must not
// disconnect a paired device or interrupt the independent assistant.
function nativeSession(receive) {
  let child;
  const pending=new Set();
  const turns=new Map();
  function stop() {
    if(child?.connected) child.send({stop:true});
    child=null;
    for(const id of pending) receive({id,error:{code:-32001,message:"Codex 已停止，请重新打开会话。"}});
    pending.clear();
    for(const [threadId,id] of turns) receive({method:"turn/completed",params:{threadId,turn:{id,status:"failed"}}});
    turns.clear();
  }
  function dispatch(raw,config) {
    const {id,method}=JSON.parse(raw);
    if(!child) {
      const env={...process.env};
      delete env.RC_CODEX_CONFIG;
      if(config) env.RC_CODEX_CONFIG=JSON.stringify(config);
      const proc=child=fork(process.argv[1],["codex",JSON.stringify(access)],{env,stdio:["ignore","ignore","ignore","ipc"]});
      const init=randomUUID(), buffer=[];
      let ready=false;
      proc.once("exit",()=>{if(proc===child) stop()});
      proc.once("error",()=>{if(proc===child) stop()});
      proc.on("message",({payload})=>{
        if(child!==proc || !payload) return;
        const packet=JSON.parse(payload);
        if(packet.id===init) {
          if(packet.error) return stop();
          proc.send({payload:JSON.stringify({method:"initialized"})});
          ready=true;
          for(const item of buffer.splice(0)) proc.send({payload:item});
          return;
        }
        if(!packet.method) pending.delete(packet.id);
        const p=packet.params;
        if(packet.method==="turn/started") turns.set(p.threadId,p.turn?.id);
        if(packet.method==="turn/completed") turns.delete(p.threadId);
        receive(packet);
      });
      proc.post=payload=>ready?proc.send({payload}):buffer.push(payload);
      proc.send({payload:JSON.stringify({method:"initialize",id:init,params:{clientInfo:{name:"remodex_web",title:"RemoteCoding",version:"1.0.0"},capabilities:{experimentalApi:true}}})});
    }
    if(method && id!=null) pending.add(id);
    child.post(raw);
  }
  return {dispatch,stop};
}

function workspace() {
  const center=manager(dir);
  const emit=packet=>engine.receive(JSON.stringify(packet));
  const builtin=assistant(dir,access,emit);
  const gate=rules.createGate(access);
  const native=nativeSession(emit);
  const catalog=createCatalog({read:name=>{
    const cfg=center.profile(name);
    if(!cfg) return readProvider(name);
    const headers=name==="claude"?{"anthropic-version":"2023-06-01","x-api-key":cfg.key}:{authorization:"Bearer "+cfg.key};
    return {base:cfg.base,initial:cfg.model,local:[cfg.model],headers};
  }});
  let claude;
  const engine=sharedEngine(dispatch,(client,payload)=>send({client,payload}));
  async function dispatch(raw) {
    const {id,method}=JSON.parse(raw);
    try {
      if(method==="initialize") return emit({id,result:{}});
      if(method==="initialized") return;
      if(method==="web/engines") return emit({id,result:{access,assistant:true,claude:true,center:true,defaultDirectory:access.workspace||require("node:os").homedir(),...await center.status()}});
      if(method==="web/modelCatalog") return emit({id,result:await catalog("codex",JSON.parse(raw).params?.refresh)});
      if(!method?.startsWith("assistant/") && !method?.startsWith("claude/")) {
        return native.dispatch(raw,center.profile("codex"));
      }
      const {params}=JSON.parse(gate.authorize(raw));
      const [name,...rest]=method.split("/");
      if(name==="claude" && !claude) claude=createClaudeRuntime(emit,catalog,access,center.profile("claude"));
      const result=await (name==="claude"?claude:builtin).handle(rest.join("/"),params);
      emit({id,result});
    } catch(error) {
      const safe=/^(附件无效|服务地址已更换|请先在|请在本机|项目目录|此会话|当前任务|找不到这条|缺少会话|消息或模型)/.test(error.message);
      emit({id,error:{code:-32001,message:safe?error.message:"请检查电脑端的引擎配置或重新打开会话。"}});
    }
  }
  lifecycle(msg=>{
    if(msg.forget) return engine.forget(msg.forget);
    if(!msg.client || typeof msg.payload!=="string") return;
    let req;
    try {req=JSON.parse(msg.payload)} catch {return;}
    if(!["web/install","web/configure"].includes(req?.method)) return engine.accept(msg.client,msg.payload);
    const reply=data=>send({client:msg.client,payload:JSON.stringify({id:req.id,...data})});
    const fail=message=>reply({error:{code:-32001,message}});
    try {
      const name=req.params.name;
      if(req.method==="web/install") {
        if(!msg.local && access.mode!=="danger-full-access") return fail("请在电脑端安装。");
        center.start(name);
      } else {
        if(!msg.local) return fail("请在电脑端配置。");
        if(engine.busy()) return fail("有任务正在执行，完成后再修改配置。");
        center.save(name,req.params);
        if(name==="codex") native.stop();
        if(name==="claude") {claude?.shutdown();claude=null;}
      }
      reply({result:{ok:true}});
    } catch {fail("请核对服务地址、模型和密钥。");}
  },()=>{center.stop();builtin.stop();claude?.shutdown();native.stop()});
}
if(role==="remote") relay();
else if(role==="codex") codexWorker();
else workspace();
send({ready:true});
