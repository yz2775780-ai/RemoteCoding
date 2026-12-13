// Modified by RemoteCoding contributors. See NOTICE.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createCatalog } = require("../src/model-catalog");
const { createClaudeRuntime } = require("../src/claude-runtime");

test("uses provider path and credentials, never forwards arbitrary metadata", async () => {
  const read = () => ({ base:"https://gateway.example/v1/", local:[], headers:{ authorization:"Bearer test" } });
  const request = async (url, options) => {
    assert.equal(url.href, "https://gateway.example/v1/models");
    assert.equal(options.headers.authorization, "Bearer test");
    assert.equal(options.redirect, "error");
    return Response.json({ data:[{ id:"gpt-new", private:"omit", supported_reasoning_efforts:["low","private"] },
      { id:"claude-other" }, { id:"gpt-hidden", hidden:true }, { id:"text-embedding-3-small" }] });
  };
  const page = await createCatalog({ read, request })("codex");
  assert.deepEqual(page.data, [{ model:"gpt-new", supportedReasoningEfforts:["low"] }]);
  assert(!JSON.stringify(page).includes("Bearer"));
});

test("gateway refresh removes withdrawn models, failures cannot reuse another credential's cache", async () => {
  const config = { base:"https://gateway.example", headers:{ authorization:"a" }, local:["configured"] };
  let id = "first";
  const catalog = createCatalog({ read:() => config, request:async url => {
    assert.equal(url.pathname, "/v1/models");
    if (!id) throw Error("offline");
    return Response.json({ data:[{ id }] });
  } });
  assert.equal((await catalog("claude")).data[0].model, "first");
  id = "second";
  assert.equal((await catalog("claude", true)).data[0].model, "second");
  id = null;
  assert.equal((await catalog("claude", true)).source, "cache");
  config.headers.authorization = "b";
  const page = await catalog("claude");
  assert.equal(page.source, "fallback");
  assert.equal(page.data[0].model, "configured");
});

test("DeepSeek discovers at origin and retains local context suffix and model restrictions", async () => {
  const read = () => ({ base:"https://api.deepseek.com/anthropic", local:["deepseek-v4-pro[1m]"],
    named:{ opus:"deepseek-v4-pro[1m]" }, allowed:["opus"] });
  const request = async url => {
    assert.equal(url.href, "https://api.deepseek.com/models");
    return Response.json({ data:[{ id:"deepseek-flash" }, { id:"deepseek-v4-pro" }] });
  };
  const result = await createCatalog({ read, request })("claude");
  assert.equal(result.source, "gateway");
  assert.deepEqual(result.data.map(x => x.model), ["deepseek-v4-pro[1m]"]);
});

test("no nonlocal cleartext requests or cross-engine session operations", async () => {
  let contacted = false;
  const catalog = createCatalog({ read:() => ({ base:"http://example.net", local:[] }),
    request:async () => { contacted = true; } });
  assert.equal((await catalog("codex")).source, "fallback");
  assert.equal(contacted, false);
  const runtime = createClaudeRuntime(() => {}, catalog);
  await assert.rejects(runtime.handle("thread/delete", { threadId:"codex-1" }), /无效/);
  runtime.shutdown();
  await assert.rejects(runtime.handle("thread/list"), /未开启/);
});
