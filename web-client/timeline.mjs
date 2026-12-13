import { fileCard, el } from "./rich.mjs";
import { renderAnswer } from "./markdown.mjs";

export function activeTurn(thread) {
  return thread.turns?.findLast(turn => turn.status === "inProgress");
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text) node.textContent = text;
  return node;
}

const toolLabels = {
  ExecCommand:"执行命令", Bash:"执行命令", Read:"读取文件", Write:"写入文件", Edit:"编辑文件", MultiEdit:"编辑文件",
  Grep:"搜索内容", Glob:"查找文件", WebSearch:"搜索网页", WebFetch:"访问网页",
  Agent:"子任务", Task:"子任务", TodoWrite:"更新计划",
};
const stepTypes = new Set(["commandExecution","fileChange","reasoning","toolUse","mcpToolCall",
  "dynamicToolCall","webSearch","collabAgentToolCall","collabToolCall"]);

function describe(item) {
  const input = item.arguments ?? item.input ?? {};
  const hint = item.hint || input.description || input.command || input.file_path || input.path ||
    input.pattern || input.query || item.query || item.prompt;
  if (item.type === "commandExecution") {
    const action = item.commandActions?.[0];
    const title = { read:"读取文件", search:"搜索内容", listFiles:"列出目录" }[action?.type] || "执行命令";
    return [title, action?.path || action?.query || action?.name || item.command];
  }
  if (item.type === "fileChange") return ["修改文件", item.changes?.map(c => c.path).join("、")];
  if (item.type === "reasoning") return ["思考摘要", item.summary?.[0]];
  if (item.type === "webSearch") return ["搜索网页", hint || item.action?.query];
  if (item.type.startsWith("collab")) return ["子任务", hint || item.tool];
  const name = item.tool || item.name || "工具";
  return [Object.hasOwn(toolLabels, name) ? toolLabels[name] : "调用 " + name, hint];
}

function operationText(item) {
  const asText = value => typeof value === "string" ? value : JSON.stringify(value, null, 2);
  switch (item.type) {
    case "commandExecution":
      return [item.command && "$ " + item.command, item.aggregatedOutput,
        item.exitCode != null ? "退出码 " + item.exitCode : ""].filter(Boolean).join("\n");
    case "fileChange":
      return [...(item.changes || []).map(file => [file.path, file.diff].filter(Boolean).join("\n")),
        item.output].filter(Boolean).join("\n");
    case "reasoning": return (item.summary || []).join("\n");
    default: return [item.detailNotice, item.arguments, item.input, item.prompt, item.action, item.result,
      item.output, item.contentItems, item.agentsStates, item.error].filter(x => x != null).map(asText).join("\n\n");
  }
}

function paintOutput(body, text, diff) {
  if (!diff) { body.textContent = text; return; }
  const fragment = document.createDocumentFragment();
  for (const line of text.split("\n")) {
    const cls = line.startsWith("+") ? "added" : line.startsWith("-") ? "removed" : "";
    fragment.append(cls ? el("span", line + "\n", cls) : line + "\n");
  }
  body.replaceChildren(fragment);
}

class Step {
  constructor(parent, read) {
    this.read = read;
    this.node = element("details", "operation");
    this.summary = element("summary", "");
    this.body = element("pre", "");
    this.more = element("button", "stepMore", "加载更多");
    this.more.type = "button";
    this.more.hidden = true;
    this.node.append(this.summary, this.body, this.more);
    parent.append(this.node);
    this.more.onclick = () => this.load();
    this.node.ontoggle = () => {
      if (this.node.open) this.render();
    };
  }

  async load() {
    const version = this.version;
    if (this.busy || !this.node.isConnected) return;
    this.busy = true;
    this.more.hidden = true;
    if (!this.text) this.body.textContent = "读取详情…";
    try {
      const page = await this.read(this.item.id, this.text.length);
      if (version !== this.version) return;
      this.text += page.text;
      paintOutput(this.body, this.text, this.item.hasDiff || this.item.tool === "Edit");
      this.more.textContent = "加载更多";
      this.more.hidden = this.text.length >= page.length;
    } catch (error) {
      if (version !== this.version) return;
      if (!this.text) this.body.textContent = error.message;
      this.more.textContent = "重试读取";
      this.more.hidden = false;
    } finally {
      if (version === this.version) this.busy = false;
    }
  }

  render() {
    if (this.item.detailLength) {
      if (!this.text) void this.load();
    } else paintOutput(this.body, operationText(this.item), this.item.type === "fileChange");
  }

  update(item, running) {
    this.item = item;
    this.version = (this.version || 0) + 1;
    this.busy = false;
    this.text = "";
    this.more.hidden = true;
    const [title, hint] = describe(item);
    const failed = ["failed","declined","error"].includes(item.status) || item.error || item.result?.isError ||
      item.success === false || (item.exitCode != null && item.exitCode !== 0);
    const stopped = ["interrupted","cancelled","canceled"].includes(item.status);
    this.node.dataset.state = failed || stopped ? "error" : running ? "active" : "done";
    const label = (failed ? "失败 · " : stopped ? "已停止 · " : running ? "正在" : "") + title;
    this.summary.replaceChildren(element("span", "", label));
    if (hint) this.summary.append(element("small", "", String(hint).slice(0,180)));
    this.node.classList.toggle("childStep", !!item.parentId);
    let { added, removed } = item;
    if (item.type === "fileChange") {
      const patch = (item.changes || []).map(c => c.diff || "").join("\n");
      added = patch.match(/^\+(?!\+\+ )/gm)?.length;
      removed = patch.match(/^-(?!-- )/gm)?.length;
    }
    if (added) this.summary.append(el("b", "+" + added, "added"));
    if (removed) this.summary.append(el("b", "−" + removed, "removed"));
    const detail = !!item.detailLength || (item.type === "commandExecution" && !!item.command) ||
      (item.type === "fileChange" && !!item.changes?.length) || !!operationText(item);
    this.node.hidden = !running && !detail && item.type === "reasoning";
    this.node.classList.toggle("plainStep", !detail);
    this.summary.tabIndex = detail ? 0 : -1;
    this.summary.onclick = detail ? null : event => event.preventDefault();
    if (this.node.open) this.render();
    this.caption = title === "思考摘要" ? "正在思考" : "正在" + title;
  }
}

function elapsed(ms) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return (seconds >= 60 ? Math.floor(seconds / 60) + " 分 " : "") + seconds % 60 + " 秒";
}

function timestamp(value) {
  return Number.isFinite(value) && value > 0 ? value * (value < 1e11 ? 1000 : 1) : null;
}

class TurnTrace {
  constructor(container, start) {
    this.start = start;
    this.node = element("details", "turnTrace");
    this.label = element("span", "");
    this.time = element("time", "");
    const summary = element("summary", "");
    this.count = element("small", "stepCount");
    this.active = new Set();
    this.visible = new Set();
    summary.append(this.label, this.time, this.count);
    this.steps = element("div", "turnSteps");
    this.receipt = element("div", "receipt", "等待电脑接收请求");
    this.steps.append(this.receipt);
    this.node.append(summary, this.steps);
    container.append(this.node);
  }

  stage(message) {
    if (this.done) return;
    this.message = message;
    const label = this.override || message;
    if (this.label.textContent !== label) this.label.textContent = label;
  }

  updateStep(step, running) {
    if (running) this.active.add(step);
    else this.active.delete(step);
    if (step.node.hidden) this.visible.delete(step);
    else this.visible.add(step);
    const total = this.visible.size;
    this.count.textContent = total ? "· " + total + " 步" : "";
    this.stage([...this.active].at(-1)?.caption || "正在处理");
  }

  tick() {
    if (!this.done) this.time.textContent = "· " + elapsed(Date.now() - this.start);
  }

  finish(turn) {
    if (this.done) return;
    this.done = true;
    const stopped = ["interrupted","cancelled","canceled"].includes(turn.status);
    const failed = !stopped && (turn.status === "failed" || turn.error);
    this.node.dataset.result = stopped ? "stopped" : failed ? "failed" : "done";
    this.label.textContent = stopped ? "已停止" : failed ? "执行失败" : "已完成";
    const end = timestamp(turn.completedAt);
    const duration = this.live ? Date.now() - this.start :
      turn.durationMs ?? (end && this.start ? end - this.start : null);
    this.time.textContent = Number.isFinite(duration) && duration >= 0 ? "· " + elapsed(duration) : "";
    this.node.open = false;
    if (this.reply) this.reply.textContent = stopped || failed ? "已收到部分回复" : "已收到回复";
    if (!this.live && !this.time.textContent && !failed && !stopped &&
        !this.steps.querySelector(".operation:not([hidden])")) {
      this.node.hidden = true;
    }
  }
}

export class Timeline {
  #traces = new Map();
  #current;
  #timer;

  pending() {
    this.#current = new TurnTrace(this.#container, Date.now());
    this.#current.stage("等待电脑确认");
    this.#watch();
    this.#scroll.scrollTop = this.#scroll.scrollHeight;
  }

  reject() {
    if (!this.#current || this.#current.id) return;
    this.#current.node.remove();
    this.#current = null;
    clearInterval(this.#timer);
  }

  waiting(message) {
    const trace = this.#current;
    if (!trace || trace.done) return;
    trace.override = message;
    trace.stage(trace.message);
  }

  #watch() {
    clearInterval(this.#timer);
    this.#current.tick();
    this.#timer = setInterval(() => this.#current?.tick(), 1000);
  }

  start(turn, restoring = false) {
    if (!turn?.id || this.#traces.has(turn.id)) return;
    const live = turn.status === "inProgress" || !restoring;
    const pending = this.#current && !this.#current.id ? this.#current : null;
    if (live && this.#current && !pending) {
      this.#finish({ id:this.#current.id, status:"interrupted" });
    }
    const trace = pending || new TurnTrace(this.#container, timestamp(turn.startedAt) ?? (live ? Date.now() : null));
    trace.id = turn.id;
    trace.live = live;
    trace.node.open = live;
    trace.receipt.textContent = "电脑已接收请求";
    trace.receipt.classList.add("confirmed");
    trace.stage("正在思考");
    this.#traces.set(turn.id, trace);
    if (live) {
      this.#current = trace;
      this.#watch();
    }
  }

  #finish(turn) {
    const trace = this.#traces.get(turn.id);
    if (!trace) return;
    trace.finish(turn);
    if (trace === this.#current) {
      clearInterval(this.#timer);
      this.#current = null;
    }
  }

  #items = new Map();
  #container;
  #scroll;
  #read;

  constructor(container, read) {
    this.#read = read;
    this.#container = container;
    this.#scroll = container.parentElement;
  }

  reset(thread) {
    clearInterval(this.#timer);
    this.#current = null;
    this.#traces.clear();
    this.#items.clear();
    this.#container.replaceChildren();
    for (const turn of thread.turns || []) {
      this.start(turn, true);
      for (const item of turn.items || []) {
        this.#item(turn.id, item, turn.status === "inProgress" && item.status === "inProgress");
      }
      if (turn.status !== "inProgress") this.#finish(turn);
    }
    this.#scroll.scrollTop = this.#scroll.scrollHeight;
  }

  #create(turnId, item) {
    if (stepTypes.has(item.type)) {
      const trace = this.#traces.get(turnId);
      return { turnId, step:new Step(trace?.steps || this.#container, this.#read) };
    }
    const body = element("article", item.type);
    const trace = this.#traces.get(turnId);
    if (trace && item.type === "userMessage") trace.node.before(body);
    else this.#container.append(body);
    return { body, turnId };
  }

  #item(turnId, item, running) {
    if (!item?.id || (!stepTypes.has(item.type) && !["userMessage", "agentMessage", "plan", "imageGeneration", "viewImage"].includes(item.type))) return;
    if (turnId && !this.#traces.has(turnId) && this.#current && !this.#current.id)
      this.start({ id:turnId });
    const trace = this.#traces.get(turnId);
    const key = JSON.stringify([turnId, item.id]);
    const entry = this.#items.get(key) || this.#create(turnId, item);
    this.#items.set(key, entry);
    const previous = entry.item;
    entry.item = { ...previous, ...item };
    if (item.detailNotice) delete entry.item.detailLength;
    if (previous?.aggregatedOutput && !item.aggregatedOutput) entry.item.aggregatedOutput = previous.aggregatedOutput;
    if (previous?.summary?.length && !item.summary?.length) entry.item.summary = previous.summary;
    entry.running = running;
    if (entry.step) {
      entry.step.update(entry.item, running);
      trace?.updateStep(entry.step, running);
    } else if (item.type === "userMessage") {
      entry.body.textContent = (item.content || []).map(part => part.text ?? "[附件]").join("\n");
    } else {
      if (item.type === "agentMessage" && trace && entry.item.text) {
        trace.stage("正在回复");
        if (!trace.reply) {
          trace.reply = element("div", "receipt confirmed", "已收到回复");
          trace.steps.append(trace.reply);
        }
      }
      const path = entry.item.savedPath || entry.item.saved_path || entry.item.file_path || entry.item.path;
      if (["imageGeneration", "viewImage"].includes(item.type)) {
        entry.body.replaceChildren((path && fileCard(path, "图片")) || "图片暂不可用");
      } else renderAnswer(entry.body, entry.item.text || "", !running);
    }
  }

  apply(method, params) {
    const scroll = this.#scroll;
    const follow = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 76;
    const { turnId, itemId, item, delta } = params;
    if (method === "turn/started") this.start(params.turn || { id:turnId });
    else if (method === "turn/plan/updated") {
      const step = params.plan?.find(item => ["inProgress", "in_progress"].includes(item.status));
      if (step) this.#current?.stage("正在执行计划");
    }
    else if (method === "codex/event/image_generation_end") {
      this.#item(turnId, { id:itemId || params.call_id, type:"imageGeneration",
        savedPath:params.saved_path || params.file_path || params.path }, false);
    } else if (method === "item/started" || method === "item/completed") {
      this.#item(turnId, item, method === "item/started");
    } else if (method === "turn/completed") {
      for (const entry of this.#items.values()) {
        if (!entry.running || !entry.step || entry.turnId !== (params.turn?.id || turnId)) continue;
        entry.running = false;
        entry.item.status = params.turn?.status || "completed";
        entry.step.update(entry.item, false);
      }
      this.#finish({ ...params.turn, id:params.turn?.id || turnId });
    } else if (typeof delta === "string" && itemId) {
      const previous = this.#items.get(JSON.stringify([turnId, itemId]))?.item;
      if (method === "item/agentMessage/delta" || method === "item/plan/delta") {
        this.#item(turnId, { id:itemId, type:method === "item/plan/delta" ? "plan" : "agentMessage",
          text:(previous?.text || "") + delta }, true);
      } else if (method === "item/reasoning/summaryTextDelta") {
        const summary = [...(previous?.summary || [])];
        const index = params.summaryIndex || 0;
        summary[index] = (summary[index] || "") + delta;
        this.#item(turnId, { id:itemId, type:"reasoning", summary }, true);
      } else if (method === "item/commandExecution/outputDelta" && previous) {
        this.#item(turnId, { ...previous, aggregatedOutput:(previous.aggregatedOutput || "") + delta }, true);
      } else if (method === "item/fileChange/outputDelta" && previous) {
        this.#item(turnId, { ...previous, output:(previous.output || "") + delta }, true);
      }
    }
    if (follow) scroll.scrollTop = scroll.scrollHeight;
  }
}
