// Only fill capabilities for an already listed model. Never grant model access.
const verifiedDefaults = new Map([
  ["gpt-6.3-astra", "medium"],
  ["gpt-6.2-sol", "low"],
  ["gpt-6.2-astra", "low"],
]);
const verifiedLevels = ["low", "medium", "high", "xhigh", "max"];

function readLevels(row) {
  const list = row?.supportedReasoningEfforts ?? row?.supported_reasoning_efforts ?? row?.supportedEffortLevels;
  if (!Array.isArray(list)) return;
  return [...new Set(list.map(option => typeof option === "string" ? option
    : option?.reasoningEffort ?? option?.reasoning_effort ?? option?.effort)
    .filter(level => typeof level === "string" && level.length))];
}

export function modelEffort(engine, item, cli) {
  const codex = engine === "codex";
  const initial = codex ? verifiedDefaults.get(item.model || item.id) : undefined;
  const native = codex ? cli : undefined;
  const levels = readLevels(item) ?? readLevels(native) ?? (initial ? verifiedLevels : []);
  const preferred = [item.defaultReasoningEffort, item.default_reasoning_effort,
    native?.defaultReasoningEffort, native?.default_reasoning_effort, initial];
  return { levels, initial: preferred.find(value => levels.includes(value)) };
}
