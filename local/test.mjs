import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { relayAddress, store, Runtime } from "./runtime.mjs";

test("only explicit WSS relay addresses without credentials are accepted", () => {
  assert.equal(relayAddress("wss://example.org:8443/relay/"), "wss://example.org:8443/relay");
  for (const url of ["http://example.org", "ws://example.org/relay", "wss://name@example.org/relay",
    "wss://example.org/other", "wss://example.org/relay?token=private"]) assert.throws(() => relayAddress(url));
});

test("one device can be revoked without erasing another or restoring a stale mirror", async t => {
  const directory = await mkdtemp(join(tmpdir(), "rc-devices-"));
  t.after(() => rm(directory, { recursive:true, force:true }));
  const runtime = Object.assign(Object.create(Runtime.prototype), {
    directory, connections:{}, historyPath:join(directory,"connections.json"),
  });
  const path = join(directory, "device-state.json");
  store(path, { trustedPhones:{ one:"a", two:"b" } });
  const [first, second] = runtime.phones();
  runtime.revoke(first);
  assert.deepEqual(runtime.phones(), [second]);
  runtime.revoke("*");
  assert.deepEqual(runtime.phones(), []);
  assert.equal(await readFile(path,"utf8"), await readFile(join(directory,"mirror.json"),"utf8"));
});

test("expired and disconnected pairing codes stay hidden", () => {
  const runtime = Object.assign(Object.create(Runtime.prototype), {
    state:"connected", pairing:{ expiresAt:Date.now() - 1 },
  });
  assert.equal(runtime.qr(), null);
  runtime.pairing.expiresAt = Date.now() + 60000;
  assert(runtime.qr().matrix.length > 0);
  runtime.state = "off";
  assert.equal(runtime.qr(), null);
});

import rules from "../phodex-bridge/src/workbench-access.js";
import { symlink } from "node:fs/promises";

test("computer controls both engines on start, resume and turn", async t => {
  const cwd = await mkdtemp(join(tmpdir(),"workbench-"));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  assert.deepEqual(rules.safePolicy({mode:"bad"}),{mode:"read-only"});
  for (const mode of ["read-only","workspace-write","danger-full-access"]) {
    const access = rules.policy({mode, workspace:cwd});
    const gate = rules.createGate(access);
    const request = method => JSON.parse(gate.authorize(JSON.stringify({
      id:1, method, params:{cwd,threadId:"one",sandbox:"bogus",config:{},input:[{type:"text",text:"hi"}]},
    }))).params;
    assert.throws(()=>request("turn/start"));
    assert.throws(()=>request("command/exec"));
    for (const method of ["thread/start","thread/resume"]) {
      assert.equal(request(method).sandbox,mode);
      assert.equal(request("claude/"+method).sandbox,undefined);
      gate.observe({id:1,result:{...rules.confirmed(access), thread:{id:"one"}}});
    }
    assert.equal(request("turn/start").sandboxPolicy.type,rules.confirmed(access).sandbox.type);
    const options = rules.claudeOptions(access,cwd);
    if (mode === "danger-full-access") assert.equal(options.permissionMode,"bypassPermissions");
    else {
      assert.ok(!options.tools.includes("Bash"));
      const hook = options.hooks.PreToolUse[0].hooks[0];
      const write = async file_path => (await hook({tool_name:"Write",tool_input:{file_path}})).hookSpecificOutput.permissionDecision;
      assert.equal(await write("../outside"),"deny");
      assert.equal(await write("ok"),access.workspace ? "allow" : "deny");
      if (access.workspace && process.platform !== "win32") {
        await symlink(tmpdir(),join(cwd,"other"));
        assert.equal(await write("other/outside"),"deny");
      }
    }
  }
});

import shared from "./shared.cjs";
for (const prefix of ["","claude/","assistant/"]) test((prefix || "codex/")+"shared request routing and turn exclusivity", () => {
  const work = [], replies = {pc:[],phone:[],next:[]};
  const hub = shared.sharedEngine(raw=>work.push(JSON.parse(raw)),(peer,raw)=>replies[peer].push(JSON.parse(raw)));
  const send = (peer,method,threadId="t") => hub.accept(peer, JSON.stringify({id:7,
    method:method==="initialize"?method:prefix+method,params:{threadId}}));
  const answer = (request,result={}) => hub.receive(JSON.stringify({id:request.id,result}));
  const event = method => hub.receive(JSON.stringify({method,params:{threadId:"t",turn:{id:"a"}}}));
  send("pc","initialize");
  send("phone","initialize");
  assert.equal(work.length,1);
  answer(work.shift());
  assert.equal(replies.phone[0].id,7);
  send("pc","thread/resume");
  send("phone","thread/resume");
  assert.equal(work.length,1);
  answer(work.shift(),{thread:{id:"t"}});
  send("phone","turn/start");
  send("pc","turn/start");
  assert.match(replies.pc.at(-1).error.message,/正在执行/);
  assert.equal(work.length,1);
  event("turn/started");
  answer(work.shift(),{turn:{id:"a",status:"inProgress"}});
  send("pc","thread/delete");
  assert.equal(work.length,0);
  send("pc","turn/start","other");
  assert.equal(work.length,1);
  answer(work.shift(),{turn:{id:"b",status:"inProgress"}});
  event("turn/completed");
  assert.equal(replies.pc.at(-1).method,"turn/completed");
  assert.equal(replies.phone.at(-1).method,"turn/completed");
  send("pc","turn/start");
  send("phone","thread/list");
  hub.forget("phone");
  send("next","initialize");
  assert.equal(work.length,3);
  answer(work.shift(),{turn:{id:"c",status:"inProgress"}});
  answer(work.shift(),{private:true});
  assert.equal(replies.next.length,0);
  answer(work.shift());
  assert.equal(replies.next.length,1);
});

test("empty Codex sessions are visible until the first turn creates history", () => {
  const calls = [], replies = [];
  const hub = shared.sharedEngine(raw=>calls.push(JSON.parse(raw)),(_,raw)=>replies.push(JSON.parse(raw)));
  const send = (method,params={})=>hub.accept("one",JSON.stringify({id:1,method,params}));
  const answer = result=>hub.receive(JSON.stringify({id:calls.shift().id,result}));
  send("initialize"); answer({});
  send("thread/start"); answer({thread:{id:"new"},approvalPolicy:"never"});
  send("thread/list"); answer({data:[]});
  assert.equal(replies.at(-1).result.data[0].id,"new");
  send("thread/resume",{threadId:"new"});
  assert.equal(replies.at(-1).result.approvalPolicy,"never");
  send("thread/read",{threadId:"new"});
  assert.equal(calls.length,0);
  hub.receive(JSON.stringify({method:"turn/started",params:{threadId:"new",turn:{id:"t"}}}));
  send("thread/resume",{threadId:"new"});
  assert.equal(calls.length,1);
  answer({thread:{id:"new"}});
});

test("old completion cannot release a newer turn, deletion clears its unanswered questions", () => {
  const calls=[], responses=[];
  const hub=shared.sharedEngine(raw=>calls.push(JSON.parse(raw)),(_,raw)=>responses.push(JSON.parse(raw)));
  const send=(method,id)=>hub.accept("pc",JSON.stringify({method,id,params:{threadId:"t"}}));
  const event=(method,id)=>hub.receive(JSON.stringify({method,params:{threadId:"t",turn:{id}}}));
  send("initialize",1);
  hub.receive(JSON.stringify({id:calls.shift().id,result:{}}));
  event("turn/started","new");
  event("turn/completed","old");
  send("turn/start",2);
  assert.equal(responses.at(-1).error.code,-32001);
  hub.receive(JSON.stringify({id:44,method:"item/tool/requestUserInput",params:{threadId:"t",turnId:"new"}}));
  event("thread/deleted");
  hub.accept("pc",JSON.stringify({id:44,result:{answers:{}}}));
  assert.equal(calls.length,0);
});

test("assistant keeps credentials local, rejects cross-engine ids and persists interrupted turns", async t => {
  const {default:registry} = await import("./engines.cjs");
  const dir = await mkdtemp(join(tmpdir(),"rc-assistant-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cfg = {model:"local",base:"http://127.0.0.1:1234/v1",key:"example"};
  assert.throws(()=>registry.provider({...cfg,base:"http://example.org"}));
  const full = registry.assistant(dir,{mode:"danger-full-access"},()=>{});
  assert.deepEqual(full.handle("model/list").data,[]);
  store(join(dir,"assistant.json"),cfg);
  assert.equal(full.handle("model/list").initial,cfg.model);
  const access = {mode:"read-only"};
  let done;
  const completion = new Promise(resolve=>{done=resolve});
  const runtime = registry.assistant(dir,access,p=>{if (p.method==="turn/completed") done(p);});
  const {thread:{id:threadId}} = runtime.handle("thread/start");
  assert.throws(()=>runtime.handle("thread/read",{threadId:"claude:foreign"}));
  const params = {threadId,input:[{type:"text",text:"hello"}]};
  const {turn} = runtime.handle("turn/start",params);
  assert.throws(()=>runtime.handle("turn/start",params));
  runtime.handle("turn/interrupt",{threadId,turnId:turn.id});
  assert.equal((await completion).params.turn.status,"interrupted");
  const next = registry.assistant(dir,access,()=>{});
  assert.equal(next.handle("thread/resume",{threadId}).thread.turns[0].status,"interrupted");
  assert.ok(!JSON.stringify(next.handle("model/list")).includes(cfg.key));
  next.handle("thread/delete",{threadId});
  assert.deepEqual(next.handle("thread/list").data,[]);
});

test("attachments stay inside the assistant protocol", () => {
  const gate=rules.createGate({mode:"read-only"});
  const params={document:"example",input:[{type:"text",text:"summarize"}],path:"untrusted"};
  const authorize=method=>JSON.parse(gate.authorize(JSON.stringify({id:9,method,params}))).params;
  assert.equal(authorize("assistant/turn/start").document,"example");
  assert.equal(authorize("assistant/turn/start").path,undefined);
  assert.equal(authorize("claude/turn/start").document,undefined);
  assert.equal(authorize("assistant/thread/list").document,undefined);
});

test("aionrs checks each step against computer permissions, streams and cancels", {
  skip:!process.env.RC_TEST_ASSISTANT,timeout:30000,
}, async t=>{
  const {createServer}=await import("node:http");
  const {default:{execute}}=await import("./aion-runtime.cjs");
  const binary=process.env.RC_TEST_ASSISTANT;
  const calls=[],events=[];
  let file="document.txt", steps, access;
  const fs=await import("node:fs");
  const project=fs.realpathSync(await mkdtemp(join(tmpdir(),"rc-tools-")));
  t.after(()=>rm(project,{recursive:true,force:true}));
  const controller=new AbortController();
  const server=createServer(async (req,res)=>{
    let raw="";
    for await (const chunk of req) raw+=chunk;
    const body=JSON.parse(raw);
    calls.push(body);
    if (file==="cancel") { controller.abort(); return; }
    res.writeHead(200,{"Content-Type":"text/event-stream"});
    function chunk(delta,finish_reason=null) {
      res.write("data: "+JSON.stringify({id:"chatcmpl-local",object:"chat.completion.chunk",
        model:"demo",created:1,choices:[{index:0,delta,finish_reason}]})+"\n\n");
    }
    const index=body.messages.filter(m=>m.role==="tool").length;
    const step=(steps || [["Read",{file_path:file}]])[index];
    if (!step) {
      chunk({role:"assistant",content:"done"});
      chunk({},"stop");
    } else {
      chunk({role:"assistant",tool_calls:[{index:0,id:"step"+index,type:"function",
        function:{name:step[0],arguments:JSON.stringify(step[1])}}]});
      chunk({},"tool_calls");
    }
    res.end("data: [DONE]\n\n");
  });
  await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
  t.after(()=>{server.closeAllConnections();server.close();});
  const run=()=>execute({binary,cfg:{model:"demo",key:"example",base:"http://127.0.0.1:"+server.address().port+"/v1"},
    signal:AbortSignal.any([controller.signal,AbortSignal.timeout(8000)]),turn:{id:"local",items:[]},
    project,access,document:"attachment-marker",messages:[{content:"previous question"},{content:"Read document.txt"}],
    send:(method,p)=>events.push([method,p])});
  await run();
  assert.deepEqual(calls[0].tools.map(tool=>tool.function.name),["Read"]);
  assert.match(JSON.stringify(calls[0].messages),/previous question/);
  assert.match(calls[1].messages.find(m=>m.role==="tool").content,/attachment-marker/);
  assert.ok(events.some(([method,p])=>method==="item/agentMessage/delta" && p.delta==="done"));
  file="../example.txt";
  await run();
  assert.match(calls[3].messages.find(m=>m.role==="tool").content,/电脑权限/);
  const target=join(project,"sample.txt");
  const write=["Write",{file_path:"sample.txt",content:"first"}];
  steps=[write];
  await run();
  assert.equal(fs.existsSync(target),false);
  access={mode:"workspace-write",workspace:project};
  fs.symlinkSync(tmpdir(),join(project,"outside"),"dir");
  const {authorizeTool}=await import("./aion-runtime.cjs");
  assert.equal(authorizeTool({name:"Write",args:{file_path:join(project,"outside","file")}},access,project),false);
  assert.equal(authorizeTool({name:"ExecCommand",args:{cmd:"pwd"}},access,project),false);
  steps=[write,["Read",{file_path:"sample.txt"}],
    ["Edit",{file_path:"sample.txt",old_string:"first",new_string:"second"}]];
  await run();
  assert.equal(await readFile(target,"utf8"),"second");
  if(process.platform!=="win32") {
    access={mode:"danger-full-access"};
    steps=[["ExecCommand",{cmd:'test -z "$API_KEY" && cat sample.txt'}]];
    await run();
    assert.match(calls.at(-1).messages.at(-1).content,/second/);
    steps=[["ExecCommand",{cmd:"echo $$ > shell.pid; sleep 20"}]];
    const pidFile=join(project,"shell.pid");
    const timer=setInterval(()=>{if(fs.existsSync(pidFile)) controller.abort();},30);
    try { await assert.rejects(run()); } finally {clearInterval(timer);}
    const pid=Number(await readFile(pidFile,"utf8"));
    assert.ok(pid>1);
    assert.throws(()=>process.kill(pid,0),{code:"ESRCH"});
    return;
  }
  file="cancel";
  await assert.rejects(run());
  assert.ok(controller.signal.aborted);
});

test("engine center isolates credentials, rejects remote writes and starts without Codex",async t=>{
  const {fork}=await import("node:child_process");
  const {once}=await import("node:events");
  const dir=await mkdtemp(join(tmpdir(),"rc-center-"));
  const proc=fork(new URL("./worker.cjs",import.meta.url),["local",'{"mode":"read-only"}'],{
    env:{...process.env,HOME:dir,PATH:"",REMODEX_DEVICE_STATE_DIR:join(dir,"local"),RC_AIONCORE:""},
    stdio:["ignore","ignore","ignore","ipc"]});
  t.after(async()=>{if(proc.connected){const finished=once(proc,"exit");proc.send({stop:true});await finished}await rm(dir,{recursive:true,force:true})});
  const {mkdir}=await import("node:fs/promises");
  await mkdir(join(dir,"local"),{recursive:true});
  let id=0;
  const call=async(method,params={},local=false)=>{
    const response=once(proc,"message",{signal:AbortSignal.timeout(12000)});
    proc.send({client:"pc",payload:JSON.stringify({id:++id,method,params}),local});
    return JSON.parse((await response)[0].payload);
  };
  assert.ok((await once(proc,"message",{signal:AbortSignal.timeout(12000)}))[0].ready);
  assert.ok((await call("initialize")).result);
  const cfg={name:"assistant",base:"https://example.org/v1",model:"demo",key:"fake-provider-key"};
  assert.ok((await call("web/configure",cfg)).error);
  assert.ok((await call("web/install",{name:"codex"})).error);
  assert.ok((await call("web/install",{name:"invalid"},true)).error);
  assert.ok((await call("web/configure",cfg,true)).result.ok);
  const status=(await call("web/engines")).result;
  assert.equal(status.details.assistant.custom,true);
  assert.ok(!JSON.stringify(status).includes(cfg.key));
  assert.equal((await call("assistant/model/list")).result.initial,"demo");
  assert.ok((await call("web/configure",{name:"assistant",reset:true},true)).result.ok);
  assert.deepEqual((await call("assistant/model/list")).result.data,[]);
});
