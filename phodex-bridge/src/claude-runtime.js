// Modified by RemoteCoding contributors. See NOTICE.
const { randomUUID } = require("node:crypto");
const { access, stat, readFile } = require("node:fs/promises");
const { homedir } = require("node:os");
const { isAbsolute, join, delimiter } = require("node:path");
const { validId } = require("./model-catalog");

const enabled = true;
const prefix = "claude:";
const rules = require("./workbench-access");
const sdk = () => import("@anthropic-ai/claude-agent-sdk");
const textOf = content => typeof content === "string" ? content :
  (Array.isArray(content) ? content.filter(x => x.type === "text").map(x => x.text).join("\n") : "");

async function requireProvider() {
  const settings = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json");
  const user = await readFile(settings, "utf8").catch(error => {
    if (error.code === "ENOENT") return "{}";
    throw error;
  });
  const env = { ...JSON.parse(user).env, ...process.env };
  if (!(env.ANTHROPIC_API_KEY || (env.ANTHROPIC_BASE_URL && env.ANTHROPIC_AUTH_TOKEN) ||
        ["CLAUDE_CODE_USE_BEDROCK","CLAUDE_CODE_USE_VERTEX","CLAUDE_CODE_USE_FOUNDRY"].some(key=>env[key]==="1")))
    throw Error("请在本机配置 Claude API 密钥或受支持的云服务。");
}

async function executable() {
  const dirs = [join(homedir(), ".local/bin"), ...(process.env.PATH || "").split(delimiter)];
  for (const dir of dirs.filter(isAbsolute)) {
    const path = join(dir, process.platform === "win32" ? "claude.exe" : "claude");
    try { await access(path, 1); return path; } catch {}
  }
  throw Error("请先在 电脑上安装 Claude Code。");
}

function summary(info) {
  return { id:prefix + info.sessionId, cwd:info.cwd, updatedAt:Math.floor(info.lastModified / 1000),
    name:(info.customTitle || info.firstPrompt || info.summary || "").slice(0, 160) };
}

// Keep large tool payloads out of thread snapshots and relay replay buffers.
function createDetailStore() {
  const cache = new Map();
  let bytes = 0;
  function save(thread, item, content) {
    const key = JSON.stringify([thread, item.id]);
    const old = cache.get(key);
    delete item.detailNotice;
    if (old) bytes -= old.bytes;
    cache.delete(key);
    const size = Buffer.byteLength(content);
    if (!size) return;
    if (size > 16 * 1024 * 1024) {
      delete item.detailLength;
      item.detailNotice = "详情超过 16 MiB，请在电脑端查看。";
      return;
    }
    cache.set(key, { content, bytes:size });
    bytes += size;
    while (bytes > 16 * 1024 * 1024 || cache.size > 1024) {
      const first = cache.keys().next().value;
      bytes -= cache.get(first).bytes;
      cache.delete(first);
    }
    item.detailLength = content.length;
  }
  function read(thread, { itemId, offset = 0 }) {
    const record = cache.get(JSON.stringify([thread, itemId]));
    if (!record || !Number.isSafeInteger(offset) || offset < 0 || offset > record.content.length)
      throw Error("找不到这条操作的详情，请重新读取会话。");
    return { text:record.content.slice(offset, offset + 24000), length:record.content.length };
  }
  return { save, read };
}

function toolInfo(block, parentId) {
  const input = block.input || {};
  const tool = String(block.name || "工具").slice(0,100);
  const hint = input.description || input.command || input.file_path || input.pattern ||
    input.query || input.url || input.path || input.prompt || "";
  const item = { id:block.id, type:"toolUse", tool, status:"inProgress",
    hint:String(hint).slice(0,180), parentId:parentId || undefined };
  let text = typeof input.command === "string" ? "$ " + input.command : "";
  if (tool === "Edit" && typeof input.old_string === "string" && typeof input.new_string === "string") {
    const lines = value => value ? value.split("\n") : [];
    const before = lines(input.old_string);
    const after = lines(input.new_string);
    item.removed = before.length;
    item.added = after.length;
    text = [input.file_path, "替换片段", ...before.map(x => "-" + x), ...after.map(x => "+" + x)].join("\n");
  }
  if (!text && Object.keys(input).length) text = JSON.stringify(input, null, 2);
  return { item, text };
}

function toolUpdates(packet, tools, save, add) {
  const content = packet.message?.content;
  if (!Array.isArray(content)) return;
  for (const block of content) {
    if (packet.type === "assistant" && block.type === "tool_use" && block.id && !tools.has(block.id)) {
      const entry = toolInfo(block, packet.parent_tool_use_id);
      tools.set(block.id, entry);
      save(entry.item, entry.text);
      add(entry.item, true);
    } else if (packet.type === "user" && block.type === "tool_result") {
      const entry = tools.get(block.tool_use_id);
      if (!entry) continue;
      const { item } = entry;
      item.status = block.is_error ? "failed" : "completed";
      const patch = packet.tool_use_result?.structuredPatch;
      if (!block.is_error && ["Edit","Write","MultiEdit"].includes(item.tool) &&
          Array.isArray(patch) && patch.length && patch.every(hunk => Array.isArray(hunk?.lines) && hunk.lines.every(line => typeof line === "string"))) {
        const lines = patch.flatMap(hunk => hunk.lines);
        item.added = lines.filter(line => line.startsWith("+")).length;
        item.removed = lines.filter(line => line.startsWith("-")).length;
        item.hasDiff = true;
        entry.text = [item.hint, ...patch.flatMap(hunk => [
          "@@ -" + hunk.oldStart + " +" + hunk.newStart + " @@", ...hunk.lines,
        ])].join("\n");
      }
      const output = textOf(block.content);
      if (output || item.hasDiff) save(item, [entry.text, output].filter(Boolean).join("\n\n"));
      tools.delete(item.id);
      add(item, false);
    }
  }
}

function history(messages, save) {
  const tools = new Map();
  const turns = [];
  for (const packet of messages) {
    const { type, message, uuid } = packet;
    toolUpdates(packet, tools, save, (item, started) => {
      if (started && turns.length) turns.at(-1).items.push(item);
    });
    if (packet.parent_tool_use_id) continue;
    const text = textOf(message?.content);
    if (!text || !["user", "assistant"].includes(type)) continue;
    if (type === "user" || !turns.length) turns.push({ id:uuid, status:"completed", items:[] });
    const time = Date.parse(packet.timestamp);
    if (Number.isFinite(time)) {
      if (type === "user") turns.at(-1).startedAt = time;
      else turns.at(-1).completedAt = time;
    }
    turns.at(-1).items.push(type === "user" ? { id:uuid, type:"userMessage", content:[{ type:"text", text }] }
      : { id:uuid, type:"agentMessage", text });
  }
  // Bound each relay response, retaining the latest conversational context.
  const recent = [];
  let bytes = 0;
  for (const turn of turns.reverse()) {
    if ((bytes += Buffer.byteLength(JSON.stringify(turn))) > 320000) {
      recent.unshift({ id:"older", status:"completed", items:[{ id:"notice", type:"agentMessage",
        text:"较早或过长的记录请在 电脑的 Claude Code 中查看。" }] });
      break;
    }
    recent.unshift(turn);
  }
  return recent;
}

function createClaudeRuntime(notify, catalog, execution, profile=null) {
  const options=profile ? {env:{...process.env,ANTHROPIC_BASE_URL:profile.base,
    ANTHROPIC_API_KEY:profile.key,ANTHROPIC_AUTH_TOKEN:"",ANTHROPIC_MODEL:profile.model},
    settingSources:[]} : {};
  const policy = rules.safePolicy(execution);
  const permissions = rules.confirmed(policy);
  const drafts = new Map();
  const active = new Map();
  const details = createDetailStore();
  const locked = new Set();
  let closed = false;

  async function models(refresh) {
    if(!profile) await requireProvider();
    const runtime = await sdk();
    const path = await executable();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    let query;
    const native = async () => {
      query = runtime.query({ prompt:(async function* () {})(), options:{
        pathToClaudeCodeExecutable:path, cwd:homedir(), settingSources:["user"], ...options, persistSession:false,
        abortController:controller, tools:[], strictMcpConfig:true,
      } });
      return query.supportedModels();
    };
    try {
      const [page, cli] = await Promise.all([catalog("claude", refresh), native().catch(() => [])]);
      const map = new Map(cli.filter(x => validId(x.value) && x.value !== "default").map(x => [x.value, x]));
      if (page.source === "local" && !page.restricted && map.size) {
        for (const model of map.keys()) if (!page.data.some(x => x.model === model)) page.data.push({ model });
      }
      for (const row of page.data) {
        row.supportedReasoningEfforts ??= map.get(row.model)?.supportedEffortLevels;
      }
      return page;
    } finally {
      clearTimeout(timeout);
      query?.close();
    }
  }

  async function list(runtime, cursor) {
    const rows = await runtime.listSessions();
    const entries = new Map(rows.filter(x => !x.archived).map(x => [prefix + x.sessionId, summary(x)]));
    for (const [id, thread] of drafts) if (!entries.has(id)) entries.set(id, thread);
    for (const [id, run] of active) entries.set(id, { ...run.info, status:{ type:"active" } });
    const start = Number(cursor) || 0;
    const data = [...entries.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(start, start + 40);
    return { data, nextCursor:start + data.length < entries.size ? String(start + data.length) : null };
  }

  async function snapshot(runtime, id, includeTurns) {
    const session = id.slice(prefix.length);
    const run = active.get(id);
    if (run) return { ...run.info, status:{ type:"active" }, turns:includeTurns ? [...run.before, run.turn] : [] };
    const info = await runtime.getSessionInfo(session);
    if (!info) {
      if (drafts.has(id)) return { ...drafts.get(id), turns:[] };
      throw Error("找不到这条 Claude Code 会话。");
    }
    const turns = includeTurns ? history(await runtime.getSessionMessages(session), details.save.bind(null, id)) : [];
    return { ...summary(info), turns };
  }

  async function stream(run) {
    const { info, turn, query, controller } = run;
    const send = (method, data) => notify({ method, params:{ threadId:info.id, turnId:turn.id, ...data } });
    const finish = (status, error) => {
      turn.status = status;
      turn.completedAt = Date.now();
      if (error) turn.error = { message:error };
      send("turn/completed", { turn:{ id:turn.id, status, completedAt:turn.completedAt, error:turn.error } });
    };
    send("turn/started", { turn:{ id:turn.id, startedAt:turn.startedAt, status:"inProgress" } });
    send("item/completed", { item:turn.items[0] });
    const tools = new Map();
    let current;
    let success = false;
    try {
      for await (const packet of query) {
        toolUpdates(packet, tools, details.save.bind(null, info.id), (item, started) => {
          if (started) turn.items.push(item);
          send(started ? "item/started" : "item/completed", { item:{ ...item } });
        });
        if (packet.parent_tool_use_id) continue;
        if (packet.type === "stream_event") {
          const event = packet.event;
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            if (!current) {
              current = { id:randomUUID(), type:"agentMessage", text:"" };
              turn.items.push(current);
            }
            current.text += event.delta.text;
            send("item/agentMessage/delta", { itemId:current.id, delta:event.delta.text });
          }
        } else if (packet.type === "assistant" && !packet.error) {
          const text = textOf(packet.message.content);
          if (text) {
            if (!current) {
              current = { id:randomUUID(), type:"agentMessage" };
              turn.items.push(current);
            }
            current.text = text;
            send("item/completed", { item:current });
            current = null;
          }
        } else if (packet.type === "result") {
          success = !packet.is_error && packet.subtype === "success";
          break;
        }
      }
    } catch {
      success = false;
    } finally {
      query.close();
      active.delete(info.id);
      if (success) drafts.delete(info.id);
      if (controller.signal.aborted) finish("interrupted");
      else if (success) finish("completed");
      else finish("failed", "Claude Code 执行失败，请在 电脑核对认证、模型和项目权限。");
    }
  }

  async function handle(method, params = {}) {
    if (!enabled || closed) throw Error("此桥接未开启 Claude Code。");
    if (method === "model/list") return models(params.refresh);
    const runtime = await sdk();
    if (method === "thread/list") return list(runtime, params.cursor);
    if (method === "thread/start") {
      const { cwd } = params;
      if (!isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory()) throw Error("项目目录不存在。");
      await executable();
      if (drafts.size >= 100) throw Error("请先清理未发送的空会话。");
      const thread = { id:prefix + randomUUID(), cwd, updatedAt:Math.floor(Date.now() / 1000) };
      drafts.set(thread.id, thread);
      return { ...permissions, thread };
    }
    const id = params.threadId;
    if (!/^claude:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) throw Error("Claude Code 会话无效。");
    const session = id.slice(prefix.length);
    if (method === "tool/detail") return details.read(id, params);
    if (method === "thread/read" || method === "thread/resume") {
      const thread = await snapshot(runtime,id,params.includeTurns !== false);
      if (method === "thread/resume") rules.project(policy,thread.cwd);
      return { ...permissions, thread };
    }
    if (method === "turn/interrupt") {
      const run = active.get(id);
      if (!run || run.turn.id !== params.turnId) throw Error("当前任务已结束。");
      run.controller.abort();
      return {};
    }
    if (active.has(id) || locked.has(id)) throw Error("此会话正在运行。");
    locked.add(id);
    try {
      const info = await runtime.getSessionInfo(session);
      if (method === "thread/delete") {
        if (!info && !drafts.has(id)) throw Error("会话不存在。");
        if (info) await runtime.deleteSession(session);
        drafts.delete(id);
        notify({ method:"thread/deleted", params:{ threadId:id } });
        return {};
      }
      if (method !== "turn/start") throw Error("不支持此操作。");
      if(!profile) await requireProvider();
      const { model, effort } = params;
      const prompt = textOf(params.input).trim();
      if (!prompt || (model && !validId(model)) ||
          (effort && !["low","medium","high","xhigh","max"].includes(effort))) throw Error("消息或模型参数无效。");
      const thread = info ? summary(info) : drafts.get(id);
      if (!thread?.cwd || !isAbsolute(thread.cwd)) throw Error("缺少会话工作目录。");
      const before = info ? history(await runtime.getSessionMessages(session), details.save.bind(null, id)) : [];
      const controller = new AbortController();
      const turn = { id:randomUUID(), startedAt:Date.now(), status:"inProgress",
        items:[{ id:randomUUID(), type:"userMessage", content:[{ type:"text", text:prompt }] }] };
      const path = await executable();
      if (closed) throw Error("桥接已关闭。");
      const query = runtime.query({ prompt, options:{
        cwd:thread.cwd, pathToClaudeCodeExecutable:path, abortController:controller,
        ...(info ? { resume:session } : { sessionId:session }), includePartialMessages:true,
        ...rules.claudeOptions(policy, thread.cwd), ...options,
        ...(model ? { model } : {}), ...(effort ? { effort } : {}),
      } });
      const run = { controller, turn, query, before, info:{ ...thread,
        name:thread.name || prompt.slice(0, 120), updatedAt:Math.floor(Date.now() / 1000) } };
      active.set(id, run);
      void stream(run);
      return { turn:{ id:turn.id, startedAt:turn.startedAt, status:"inProgress" } };
    } finally {
      locked.delete(id);
    }
  }

  return { handle, enabled, shutdown() {
    closed = true;
    for (const run of active.values()) run.controller.abort();
  } };
}

module.exports = { createClaudeRuntime };
