// Modified by RemoteCoding contributors. See NOTICE.
// Read only user-owned configuration. No endpoint, headers or secrets from the phone.
const { readFile } = require("node:fs/promises");
const { homedir } = require("node:os");
const { join } = require("node:path");
const { createHash } = require("node:crypto");
const { parse } = require("smol-toml");

const validId = value => typeof value === "string" && /^[\w][\w.:+/@-]{0,155}(?:\[1m\])?$/i.test(value);
const options = ["minimal", "low", "medium", "high", "xhigh", "max"];
const json = async path => JSON.parse(await readFile(path, "utf8"));
const withoutContext = id => id.replace(/\[1m\]$/i, "");

async function readProvider(engine, env = process.env, home = homedir()) {
  if (engine === "claude") {
    const file = join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "settings.json");
    const config = await json(file).catch(error => {
      if (error.code === "ENOENT") return {};
      throw error;
    });
    const vars = { ...config.env, ...env };
    const aliases = ["OPUS", "SONNET", "HAIKU"].map(key => vars["ANTHROPIC_DEFAULT_" + key + "_MODEL"] || key.toLowerCase());
    const named = { opus:aliases[0], sonnet:aliases[1], haiku:aliases[2] };
    const model = vars.ANTHROPIC_MODEL || config.model;
    const initial = Object.hasOwn(named, model) ? named[model] : model;
    const local = [...new Set([initial, ...aliases, vars.ANTHROPIC_CUSTOM_MODEL_OPTION].filter(validId))];
    const headers = { "anthropic-version":"2023-06-01" };
    if (vars.ANTHROPIC_AUTH_TOKEN) headers.authorization = "Bearer " + vars.ANTHROPIC_AUTH_TOKEN;
    if (vars.ANTHROPIC_API_KEY) headers["x-api-key"] = vars.ANTHROPIC_API_KEY;
    const external = ["BEDROCK","VERTEX","FOUNDRY"].some(name => vars["CLAUDE_CODE_USE_" + name] === "1");
    return { base:external ? null : vars.ANTHROPIC_BASE_URL, headers, initial, local, allowed:config.availableModels, named };
  }
  const dir = env.CODEX_HOME || join(home, ".codex");
  const config = parse(await readFile(join(dir, "config.toml"), "utf8"));
  const profile = config.profiles?.[config.profile] || {};
  const name = profile.model_provider || config.model_provider || "openai";
  const provider = config.model_providers?.[name] || {};
  const initial = profile.model || config.model;
  const key = provider.env_key ? env[provider.env_key] : provider.experimental_bearer_token ||
    (provider.requires_openai_auth && (await json(join(dir, "auth.json")).catch(() => ({}))).OPENAI_API_KEY);
  return { base:provider.base_url, headers:key ? { authorization:"Bearer " + key } : {}, initial,
    mirror:name === "mirror", local:[initial].filter(validId) };
}

async function discover(engine, config, request) {
  const url = new URL(config.base);
  const loopback = ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || (loopback && url.protocol === "http:"))) throw Error("Invalid provider");
  const path = url.pathname.replace(/\/+$/, "");
  if (engine === "claude" && url.hostname === "api.deepseek.com" && path === "/anthropic") {
    url.pathname = "/models";
  } else {
    url.pathname = path + (engine === "claude" && !path.endsWith("/v1") ? "/v1/models" : "/models");
    if (engine === "claude") url.search = "?limit=1000";
  }
  const response = await request(url, { headers:config.headers, redirect:"error", signal:AbortSignal.timeout(4500) });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("Unavailable");
  }
  const parts = [];
  let size = 0;
  for await (const part of response.body) {
    if ((size += part.length) > 2_000_000) throw Error("Oversized catalog");
    parts.push(part);
  }
  const body = JSON.parse(Buffer.concat(parts).toString());
  const rows = body.data ?? body.models;
  if (!Array.isArray(rows) || body.has_more || body.nextCursor) throw Error("Incomplete catalog");
  const result = [];
  for (const row of rows) {
    const model = row?.id ?? row?.slug ?? row?.model;
    if (!validId(model) || row.hidden || (row.visibility && row.visibility !== "list")) continue;
    const levels = row.supportedReasoningEfforts ?? row.supported_reasoning_efforts ?? row.supportedEffortLevels;
    const supported = Array.isArray(levels) ? levels.map(x => x?.reasoningEffort ?? x?.reasoning_effort ?? x?.effort ?? x)
      .filter(x => options.includes(x) || (engine === "codex" && x === "none")) : undefined;
    // Ignore non-chat endpoints and known models for the other protocol.
    if (/^(?:tts-|whisper-|text-embedding-|dall-e-|gpt-image-|omni-moderation-)/i.test(model)) continue;
    if (engine === "codex" ? /^claude-/i.test(model) : /^(?:gpt-|o[134]-)/i.test(model)) continue;
    const initial = row.defaultReasoningEffort ?? row.default_reasoning_effort;
    result.push({ model, supportedReasoningEfforts:supported,
      ...(supported?.includes(initial) ? { defaultReasoningEffort:initial } : {}) });
  }
  if (rows.length && !rows.some(x => validId(x?.id ?? x?.slug ?? x?.model))) throw Error("Invalid catalog");
  return result.slice(0, 1000);
}

async function gatewayRequest(url, options) {
  if (process.platform !== "darwin" || url.protocol !== "https:" || process.env.NODE_EXTRA_CA_CERTS) {
    return fetch(url, options);
  }
  // The launch agent may not inherit the terminal's CA configuration.
  const ca = await readFile("/etc/ssl/cert.pem", "utf8").catch(() => null);
  if (!ca) return fetch(url, options);
  return new Promise((resolve, reject) => {
    require("node:https").get(url, { ca, headers:options.headers, signal:options.signal }, res => {
      if (res.statusCode !== 200) {
        res.destroy();
        return reject(Error("Unavailable"));
      }
      resolve({ ok:true, body:res });
    }).on("error", reject);
  });
}

function createCatalog({ read = readProvider, request = gatewayRequest } = {}) {
  // Keep last successful lists in process memory, never on the relay or browser.
  const cache = new Map();
  return async function catalog(engine, refresh = false) {
    if (!["codex", "claude"].includes(engine)) throw Error("Unknown engine");
    const config = await read(engine);
    const key = createHash("sha256").update(JSON.stringify([engine, config])).digest("hex");
    const last = cache.get(key);
    let data, source = "local";
    if (config.base) {
      try {
        data = !refresh && last && Date.now() - last.time < 60000 ? last.data : await discover(engine, config, request);
        if (data !== last?.data) {
          if (cache.size >= 12) cache.delete(cache.keys().next().value);
          cache.set(key, { data, time:Date.now() });
        }
        source = "gateway";
      } catch {
        if (last && Date.now() - last.time < 86400000) {
          source = "cache";
          data = last.data;
        } else source = "fallback";
      }
    }
    const allowed = Array.isArray(config.allowed) ? config.allowed.map(x => config.named?.[x] || x) : null;
    const rows = (data ?? config.local.map(model => ({ model }))).map(row => {
      const model = config.local.find(id => withoutContext(id) === row.model) || row.model;
      return { ...row, model };
    }).filter(row => !allowed || allowed.includes(row.model));
    return { source, mirror:!!config.mirror, restricted:!!allowed, data:rows, initial:rows.find(row => row.model === config.initial)?.model };
  };
}

module.exports = { createCatalog, readProvider, validId };
