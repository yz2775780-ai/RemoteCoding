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
for (const prefix of ["","claude/"]) test((prefix || "codex/")+"shared request routing and turn exclusivity", () => {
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
