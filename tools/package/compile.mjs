import { createHash } from "node:crypto";
import { build, transform } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { gzipSync } from "node:zlib";
import { Script } from "node:vm";
import { cachedDataVersionTag } from "node:v8";

if (process.version !== "v26.14.0") throw Error("Use Node 26.14.0");
const read = f => readFileSync(f,"utf8");
function save(name, value) {
  const dest = join("tools/package/payload", name+".gz");
  mkdirSync(dirname(dest), {recursive:true});
  writeFileSync(dest, gzipSync(value, {level:9}));
}
function swap(text, before, after) {
  if (!text.includes(before)) throw Error("Review changed source: " + before);
  return text.replace(before, after);
}
function update(f, before, after) { writeFileSync(f, swap(read(f),before,after)); }

// Apply adaptations to an isolated archive, never the developer checkout.
const server = "local/server.mjs";
const address = read("tools/package/community.json");
const origin = new URL(JSON.parse(address).origin);
if (origin.protocol !== "https:" || origin.origin !== JSON.parse(address).origin) throw Error("Invalid community origin");
save("community.json", address);
const checksum = createHash("sha256").update(address).digest("hex");
update(server, 'process.env.RC_COMMUNITY_ORIGIN ?? "https://remotecoding.aimath.top"', '(() => { const data = readFileSync(join(__dirname, "community.json")); if (hash(data) !== "' + checksum + '") throw Error("Invalid community configuration"); return JSON.parse(data).origin; })()');
update(server,'process.chdir(fileURLToPath(new URL("../", import.meta.url)));','process.chdir(__dirname);');
update(server, 'const host = "127.0.0.1:8787";', 'const port = Number(process.env.REMOTE_CODING_PORT || 8787); if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error("Invalid local port"); const host = "127.0.0.1:" + port;');
update(server, "server.listen(8787,", "server.listen(port,");
update(server, "8787 端口", "本机端口");
update("local/runtime.mjs",'const require = createRequire(new URL("../phodex-bridge/package.json", import.meta.url));','');
update("local/runtime.mjs",'new URL("worker.cjs", import.meta.url)', 'join(__dirname,"worker.cjs")');
for (const file of ["local/runtime.mjs","local/aion-runtime.cjs"]) update(file, '".remoteCoding"', '".rc-free"');
update("local/control.mjs",'createRequire(new URL("../phodex-bridge/package.json", import.meta.url))','require');
update("local/autostart.mjs",'fileURLToPath(new URL("./server.mjs", import.meta.url))','join(__dirname,"workbench.cjs")');
update("local/autostart.mjs", "const launcher = null;", 'const launcher = join(__dirname,process.platform==="win32"?"RemoteCoding.exe":"RemoteCoding");');
update("local/autostart.mjs", 'org.remotecoding.workbench','org.remotecoding.free');
update("local/autostart.mjs", 'RemoteCoding.lnk','RemoteCoding-Free.lnk');
update("phodex-bridge/src/claude-runtime.js",'import("@anthropic-ai/claude-agent-sdk")','Promise.resolve().then(() => loadSDK())');
update("relay/server.js",'if (require.main === module)', 'if (true)');
update("relay/server.js",'process.env.RELAY_BIND_HOST || "127.0.0.1"', '"127.0.0.1"');
const web = read("web-client/server.mjs");
const body = web.slice(0, web.indexOf("if (process.argv[1]")).replaceAll("node_modules/", "vendor/");
if (!body.includes("export async function serve")) throw Error("Web entry changed");
writeFileSync("web-client/server.mjs",swap(body,'new URL(file, import.meta.url)','new URL(file, pathToFileURL(__dirname + "/web/site"))'));
writeFileSync("web-client/entry.mjs", 'import {serve} from "./server.mjs";import {createServer} from "node:http";createServer((req,res)=>serve(req,res)).listen(Number(process.env.PORT || 18787),"127.0.0.1");');
const version = [process.version, process.platform, process.arch, cachedDataVersionTag()];
for (const [name,entry] of Object.entries({
  workbench:server, worker:"local/worker.cjs", web:"web-client/entry.mjs", relay:"relay/server.js",
})) {
  const result = await build({entryPoints:[entry], bundle:true, metafile:true, write:false, platform:"node",
    target:"node26", format:"cjs", minify:true, legalComments:"none", charset:"ascii",
    nodePaths:[join(process.cwd(),"phodex-bridge/node_modules")], external:["bufferutil","utf-8-validate"]});
  for (const source of Object.keys(result.metafile.inputs)) {
    if (source.includes("node_modules/") && !/^(relay|phodex-bridge)\/node_modules\/(ws|smol-toml|qrcode-terminal)\//.test(source))
      throw Error("Review new packaged dependency " + source);
  }
  const code = "(function(require,__dirname,module,loadSDK){" + result.outputFiles[0].text + "\n})";
  const script = new Script(code, {filename:"Runtime"});
  const bytes = script.createCachedData();
  if (bytes.includes(Buffer.from(process.cwd()))) throw Error("Embedded build path");
  save(name+".bin",bytes);
  save(name+".cjs", read("tools/package/loader.cjs")
    .replace("VERSION_TUPLE", JSON.stringify(version)).replace("CODE_LENGTH",String(code.length))
    .replace("BYTECODE_HASH",createHash("sha256").update(bytes).digest("hex")));
}

// Enumerate only resources the production server actually exposes.
const resources = new Set(JSON.parse(web.match(/const files = new Set\((\[[^;]+\])\)/)[1]));
resources.add("admin.html");
for (const name of resources) {
  const raw = read("web-client/"+name);
  if (name === "app.mjs" && /(?:sandbox|type)\s*:\s*["']danger(?:FullAccess|-full-access)["']/.test(raw)) throw Error("Unexpected policy");
  const value = /\.(m?js|css)$/.test(name) ? (await transform(raw, {
    loader:name.endsWith(".css")?"css":"js", minify:true, legalComments:"none", target:"es2022",
  })).code : raw;
  save("web/"+name, /\.(m?js|css)$/.test(name) ? "/*! Modified by RemoteCoding. See NOTICE.txt */\n"+value : value);
}
const assets = [...web.matchAll(/"[^"]+":"([^"]+\.(?:m?js|css))"/g)].map(m=>m[1]);
assets.push("jsqr/dist/jsQR.js","marked/lib/marked.esm.js","tweetnacl/nacl-fast.min.js");
for (const f of readdirSync("web-client/node_modules/katex/dist/fonts"))
  if (/^KaTeX_[\w-]+\.woff2$/.test(f)) assets.push("katex/dist/fonts/"+f);
for (const asset of assets) {
  const file = "node_modules/"+asset;
  let value = readFileSync(join("web-client",file));
  if (!asset.endsWith(".woff2")) value = value.toString().replace(/\/\/# sourceMappingURL=.*$/gm,"");
  save("web/vendor/"+asset,value);
}
console.log("Compiled four runtimes and",resources.size+assets.length,"browser resources");
