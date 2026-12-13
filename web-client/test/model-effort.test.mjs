import test from "node:test";
import assert from "node:assert/strict";
import { modelEffort } from "../model-effort.mjs";

test("catalog capabilities win without intersection, even when explicitly empty", () => {
  const model = "gpt-6.3-astra";
  const cli = { supportedReasoningEfforts:[{ reasoningEffort:"high" }], defaultReasoningEffort:"high" };
  assert.deepEqual(modelEffort("codex", { model, supportedReasoningEfforts:["minimal", "low"],
    defaultReasoningEffort:"minimal" }, cli), { levels:["minimal","low"], initial:"minimal" });
  assert.deepEqual(modelEffort("codex", { model }, cli), { levels:["high"], initial:"high" });
  assert.deepEqual(modelEffort("codex", { model, supportedReasoningEfforts:[] }, cli).levels, []);
  assert.deepEqual(modelEffort("codex", { model }, { supported_reasoning_efforts:[] }).levels, []);
});

test("only known Codex IDs get verified defaults", () => {
  for (const model of ["gpt-6.3-astra","gpt-6.2-astra","gpt-6.2-sol"]) {
    assert.deepEqual(modelEffort("codex", {model}), {
      levels:["low","medium","high","xhigh","max"], initial:model === "gpt-6.3-astra" ? "medium" : "low",
    });
  }
  assert.deepEqual(modelEffort("codex", {model:"other"}).levels, []);
  assert.deepEqual(modelEffort("claude", {model:"gpt-6.3-astra"}).levels, []);
  assert.deepEqual(modelEffort("claude", {model:"deepseek",supportedEffortLevels:["low","high"]}).levels, ["low","high"]);
});
