import {el} from "./rich.mjs";

export function showPlan(entries = []) {
  const bar = document.querySelector("#progress");
  bar.hidden = !entries.length;
  const current = entries.find(item => item.status === "inProgress" || item.status === "in_progress");
  const count = entries.filter(item => item.status === "completed").length;
  bar.querySelector("summary").textContent = (current?.step || "任务计划") + " · " + count + "/" + entries.length;
  const list = bar.querySelector("ol");
  list.replaceChildren();
  for (const entry of entries) {
    const done = entry.status === "completed";
    list.append(el("li", (done ? "✓ " : entry === current ? "● " : "○ ") + entry.step, done ? "added" : ""));
  }
  if (bar.hidden) bar.open = false;
}

export function isQuestion(method) {
  return ["item/tool/requestUserInput","tool/requestUserInput"].includes(method);
}

const form = document.querySelector("#questions");
let shown;
export function showQuestions(request, reply, onError) {
  form.hidden = !request;
  if (shown === request) return;
  shown = request;
  form.replaceChildren();
  form.onsubmit = null;
  if (!request) return;
  const read = request.params.questions.map((q, index) => {
    const group = el("fieldset");
    group.append(el("legend",q.question || q.header));
    for (const choice of q.options || []) {
      const label = el("label"), input = el("input");
      input.type = q.multiSelect ? "checkbox" : "radio";
      input.name = "choice-" + index;
      input.value = choice.label;
      label.append(input,el("span",choice.label));
      if (choice.description) label.append(el("small",choice.description));
      group.append(label);
    }
    const free = el("input");
    free.type = q.isSecret ? "password" : "text";
    free.autocomplete = "off";
    free.placeholder = q.options?.length ? "其他回答" : "输入回答";
    if (!q.options?.length || q.isOther) group.append(free);
    form.append(group);
    return () => {
      const picks = [...group.querySelectorAll(":checked")].map(i => i.value);
      const answers = free.value.trim() ? [free.value] : picks;
      if (!answers.length) throw Error("请回答所有问题");
      return [q.id, {answers}];
    };
  });
  const submit = el("button","提交回答","primary");
  form.append(submit);
  form.onsubmit = async event => {
    event.preventDefault();
    if (shown !== request || submit.disabled) return;
    submit.disabled = true;
    try { await reply({answers:Object.fromEntries(read.map(fn => fn()))}); }
    catch (error) { onError(error); }
    finally { submit.disabled = false; }
  };
}
