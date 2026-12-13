// Only the authenticated computer selects providers. No package, path or command from RPC.
const fs=require("node:fs");
const path=require("node:path");
const {execFile}=require("node:child_process");
const run=require("node:util").promisify(execFile);
const {randomUUID}=require("node:crypto");
const registry=require("./engines.cjs");
const native=["codex","claude"];
const versions={codex:"0.153.4",claude:"2.1.325"};
const platform=process.platform+"-"+process.arch;
const ext=process.platform==="win32"?".exe":"";

function manager(dir) {
  const root=path.dirname(dir), store=path.join(root,"tools");
  const original=process.env.PATH;
  const location=name=>path.join(store,name);
  function folder(name,base=location(name)) {
    const modules=path.join(base,"node_modules");
    if(name==="claude") return path.join(modules,"@anthropic-ai","claude-code-"+platform);
    const vendor=path.join(modules,"@openai","codex","vendor");
    const target=fs.readdirSync(vendor).find(n=>fs.existsSync(path.join(vendor,n,"bin","codex"+ext)));
    if(!target) throw Error("Invalid CLI");
    return path.join(vendor,target,"bin");
  }
  function paths() {
    const dirs=[path.join(root,"bin")];
    for(const name of native) {
      try { if(fs.existsSync(location(name))) dirs.push(folder(name)); } catch {}
    }
    process.env.PATH=[...dirs,original].join(path.delimiter);
  }
  paths();
  const file=name=>path.join(dir,name+".json");
  function profile(name) {
    if(![...native,"assistant"].includes(name)) throw Error();
    if(!fs.existsSync(file(name))) return null;
    return registry.provider(JSON.parse(fs.readFileSync(file(name),"utf8")));
  }
  function save(name,data) {
    if(![...native,"assistant"].includes(name)) throw Error();
    if(data.reset===true) return fs.rmSync(file(name),{force:true});
    const config=registry.provider(data);
    if(config.key.length>2048 || config.base.length>1024 || (name!=="assistant" && !config.key.trim())) throw Error();
    const tmp=file(name)+"."+randomUUID();
    try {
      fs.writeFileSync(tmp,JSON.stringify(config),{mode:0o600,flag:"wx"});
      fs.renameSync(tmp,file(name));
    } finally {fs.rmSync(tmp,{force:true});}
  }
  const jobs={};
  const controller=new AbortController();
  let probing;
  async function inspect() {
    const available=await registry.discover(dir);
    const details={};
    for(const name of ["assistant",...native]) {
      const item=details[name]={custom:fs.existsSync(file(name)),job:jobs[name]};
      if(name==="assistant") continue;
      item.managed=fs.existsSync(location(name));
      const bin=registry.locate(name);
      if(!bin || bin.endsWith(".cmd")) continue;
      try {
        const {stdout}=await run(bin,["--version"],{timeout:4000,windowsHide:true,maxBuffer:65536});
        item.version=stdout.match(/\d+\.\d+\.\d+/)?.[0];
      } catch {item.warning=true;}
    }
    return {available,details};
  }
  function status() {
    if(!probing) probing=inspect().finally(()=>{probing=null});
    return probing;
  }
  async function install(name) {
    fs.mkdirSync(store,{recursive:true,mode:0o700});
    const stage=fs.mkdtempSync(path.join(store,"stage-"));
    try {
      const pkg=name==="codex"?"@openai/codex@"+versions.codex+"-"+platform:
        "@anthropic-ai/claude-code-"+platform+"@"+versions.claude;
      const args=["install","--prefix",stage,"--ignore-scripts","--no-save","--no-package-lock",
        "--no-audit","--no-fund","--fetch-retries=1","--registry=https://registry.npmjs.org",pkg];
      const options={cwd:stage,timeout:240000,killSignal:"SIGKILL",windowsHide:true,signal:controller.signal};
      if(process.platform==="win32") {
        const npm=process.env.npm_execpath || path.join(path.dirname(process.execPath),"node_modules/npm/bin/npm-cli.js");
        await run(process.execPath,[npm,...args],options);
      } else await run("npm",args,options);
      const bin=path.join(folder(name,stage),name+ext);
      const {stdout}=await run(bin,["--version"],{timeout:10000,windowsHide:true,signal:controller.signal});
      if(!stdout.includes(versions[name])) throw Error();
      fs.renameSync(stage,location(name));
      paths();
    } finally {fs.rmSync(stage,{recursive:true,force:true});}
  }
  function start(name) {
    if(!native.includes(name) || !/^(darwin|linux|win32)-(arm64|x64)$/.test(platform)) throw Error();
    if(jobs[name]==="installing" || registry.installed(name)) return;
    jobs[name]="installing";
    install(name).then(()=>{jobs[name]="installed"},()=>{jobs[name]="failed"});
  }
  return {status,profile,save,start,stop:()=>controller.abort()};
}
module.exports={manager};
