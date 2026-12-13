// One process owns both engines. Client RPC ids are scoped to a single connection.
const { randomUUID } = require("node:crypto");

function sharedEngine(dispatch, deliver) {
  const clients = new Set();
  const pending = new Map();
  const running = new Map();
  const opening = new Map();
  const questions = new Map();
  const drafts = new Map();
  let initializing;

  function reply(client, message) {
    if (clients.has(client)) deliver(client, JSON.stringify(message));
  }
  function broadcast(payload) {
    for (const client of clients) deliver(client, payload);
  }
  function forget(client) {
    clients.delete(client);
    // Keep in-flight mutations reserved, but never reply to the disconnected peer.
    for (const request of pending.values()) {
      request.targets = request.targets.filter(target => target.client !== client);
    }
  }
  // A start reply and a live notification can arrive in either order.
  function started(thread, turn) {
    drafts.delete(thread);
    if (turn) running.set(thread,{turn});
  }
  function finish(thread, turn, deleted = false) {
    if (deleted) drafts.delete(thread);
    const current = running.get(thread);
    if (deleted || !current?.turn || current.turn === turn) running.delete(thread);
    for (const [key,{params}] of questions) {
      if (params?.threadId === thread && (deleted || !turn || params.turnId === turn)) questions.delete(key);
    }
  }
  function release(id) {
    const request = pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(id);
    if (initializing === request) initializing = null;
    if (opening.get(request.thread) === request) opening.delete(request.thread);
    return request;
  }
  function accept(client, raw) {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== "object") return;
    const {id,method,params} = msg;
    if (method === "initialize") clients.add(client);
    if (!clients.has(client)) return;
    if (typeof method !== "string") {
      if (!questions.has(id) || !msg.result?.answers) return;
      questions.delete(id);
      dispatch(raw);
      broadcast(JSON.stringify({method:"serverRequest/resolved",params:{requestId:id}}));
      return;
    }
    if (id == null) {
      if (method === "initialized") dispatch(raw);
      return;
    }
    const thread = params?.threadId;
    const action = method.replace(/^(?:claude|assistant)\//,"");
    const target = {client,id};
    const fail = message => reply(client,{id,error:{code:-32001,message}});
    if (method === "initialize" && initializing) {
      initializing.targets.push(target);
      return;
    }
    if (action === "thread/resume" && thread && opening.has(thread)) {
      const other = opening.get(thread);
      if (other.method === method) { other.targets.push(target); return; }
    }
    if (pending.size >= 512) return fail("请求过多，请稍后再试。");
    // Codex cannot resume from disk before its first turn creates a rollout.
    if (drafts.has(thread) && (method === "thread/resume" || method === "thread/read")) {
      const draft = drafts.get(thread);
      return reply(client,{id,result:method === "thread/read" ? {thread:draft.thread} : draft});
    }
    const request = {targets:[target],thread,method,firstPage:method === "thread/list" && !params?.cursor};
    if (action === "turn/start" || action === "thread/delete") {
      if (typeof thread !== "string" || !thread) return fail("缺少会话编号。");
      if (running.has(thread)) return fail("该会话正在执行任务，请等待结束后再试。");
      running.set(thread, request);
    }
    if (method === "initialize") initializing = request;
    if (action === "thread/resume" && thread) opening.set(thread,request);
    const key = randomUUID();
    pending.set(key,request);
    request.timer = setTimeout(() => {
      receive(JSON.stringify({id:key,error:{code:-32002,message:"请求超时，请重新打开会话核对状态。"}}));
    }, 120000);
    request.timer.unref();
    dispatch(JSON.stringify({...msg,id:key}));
  }

  function receive(raw) {
    let packet;
    try { packet = JSON.parse(raw); } catch { return; }
    const {method,id,params,result} = packet;
    if (!method) {
      const request = release(id);
      if (!request) return;
      const {thread,targets} = request;
      if (request.method === "thread/start" && result?.thread?.id && !result.thread.turns?.length) {
        if (drafts.size >= 100) drafts.delete(drafts.keys().next().value);
        drafts.set(result.thread.id,result);
      }
      if (request.firstPage && Array.isArray(result?.data) && drafts.size) {
        const ids = new Set(result.data.map(row=>row.id));
        for (const draft of drafts.values()) if (!ids.has(draft.thread.id)) result.data.unshift(draft.thread);
      }
      if (running.get(thread) === request) {
        if (result?.turn?.id && result.turn.status === "inProgress") started(thread,result.turn.id);
        else if (result && request.method.endsWith("thread/delete")) finish(thread,null,true);
        else running.delete(thread);
      }
      for (const target of targets) {
        reply(target.client,{...packet,id:target.id});
        if (request.method === "initialize" && result) {
          for (const question of questions.values()) reply(target.client,question);
        }
      }
      if (result && /^((?:claude|assistant)\/)?thread\/(start|delete)$/.test(request.method)) {
        broadcast(JSON.stringify({method:"web/catalogChanged",params:{assistant:request.method.startsWith("assistant/"),claude:request.method.startsWith("claude/")}}));
      }
      return;
    }
    const thread = params?.threadId;
    if (id != null && ["item/tool/requestUserInput","tool/requestUserInput"].includes(method)) {
      questions.set(id,packet);
    }
    if (method === "serverRequest/resolved") questions.delete(params?.requestId);
    if (thread && !params.remodexReplayedEvent) {
      const turn = params.turn?.id || params.turnId;
      if (method === "turn/started") started(thread,turn);
      if (method === "turn/completed") finish(thread,turn);
      if (method === "thread/deleted") finish(thread,null,true);
    }
    broadcast(raw);
  }
  return {accept,receive,forget,busy:()=>running.size>0};
}
module.exports = {sharedEngine};
