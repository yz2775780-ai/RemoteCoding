// Reproduce the AionCore 0.2.2 engine dependency with host-authorized execution tools.
// Upstream iOfficeAI/aionrs v0.2.11, Apache-2.0. Retain upstream notices.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtempSync, readFileSync, writeFileSync, mkdirSync, copyFileSync, renameSync, rmSync, existsSync} from "node:fs";
import {tmpdir, homedir} from "node:os";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

export function restrict(root) {
  function patch(file,before,after) {
    const target=join(root,"crates",file);
    const content=readFileSync(target,"utf8");
    if(content.split(before).length!==2) throw Error("Unexpected aionrs source: "+file);
    writeFileSync(target,"// Modified by RemoteCoding: apply the computer's execution policy.\n"+content.replace(before,after));
  }
  patch("aion-cli/src/bootstrap.rs","AgentBootstrap::new(config, cwd, output);",`AgentBootstrap::new(config, cwd, output)
        .tool_policy(aion_agent::tool_policy::ToolPolicy::allow_only(
            match std::env::var("RC_ACCESS").as_deref() {
                Ok("danger-full-access") => vec!["Read","Write","Edit","ExecCommand"],
                Ok("workspace-write") => vec!["Read","Write","Edit"],
                _ => vec!["Read"],
            }));`);
  patch("aion-agent/src/output/protocol_sink.rs",'version: env!("CARGO_PKG_VERSION").to_string(),',
    'version: "0.2.11-rc-tools2".to_string(),');
  // A model, user project or upstream auto-approval default cannot bypass the host gate.
  patch("aion-agent/src/orchestration.rs",`let needs_approval = !auto_approve
            && !allow_list.contains(&name.to_string())
            && !approval_manager.is_auto_approved(&category.to_string());`,
    `let _ = (auto_approve, allow_list);
        let needs_approval = true;`);
  patch("aion-agent/src/engine.rs","let (executable_results, executable_modifiers, follow_up_blocks) =",`
        let mut executable_tool_calls = executable_tool_calls;
        if let Some(root) = std::env::var_os("RC_PROJECT") {
            for call in &mut executable_tool_calls {
                if let ContentBlock::ToolUse { name, input, .. } = call {
                    if let Some(file) = input["file_path"].as_str() {
                        if !(name == "Read" && file == "document.txt" && std::env::var_os("RC_ATTACHMENT").is_some()) {
                            let absolute = std::path::Path::new(&root).join(file);
                            input["file_path"] = serde_json::Value::String(absolute.to_string_lossy().into_owned());
                        }
                    }
                }
            }
        }
        let (executable_results, executable_modifiers, follow_up_blocks) =`);
  patch("aion-tools/src/exec_command.rs","command_builder.envs(&self.runtime_env).current_dir(&cwd);",`
        command_builder.envs(&self.runtime_env)
            .current_dir(std::env::var_os("RC_PROJECT").map(PathBuf::from).unwrap_or(cwd))
            .env("HOME", std::env::var_os("RC_HOME").unwrap_or_default())
            .env("USERPROFILE", std::env::var_os("RC_HOME").unwrap_or_default());
        for key in ["API_KEY","BASE_URL","MODEL","RC_ACCESS","RC_HOME","RC_PROJECT","RC_CANCEL","RC_ATTACHMENT"] {
            command_builder.env_remove(key);
        }`);
  patch("aion-tools/src/write.rs","std::fs::write(&tmp_path, content)",`std::fs::OpenOptions::new()
            .write(true).create_new(true).open(&tmp_path)
            .and_then(|mut f| std::io::Write::write_all(&mut f,content.as_bytes()))`);
  // Let upstream Unix process groups and Windows Job Objects terminate children on cancel.
  patch("aion-process/src/runner.rs","match tokio::time::timeout(self.timeout, child.wait()).await {",`
        let cancel = std::env::var_os("RC_CANCEL");
        let result = tokio::time::timeout(self.timeout, async {
            loop {
                if let Some(status) = child.try_wait()? { return Ok::<_,std::io::Error>(status); }
                if cancel.as_ref().is_some_and(|file| std::path::Path::new(file).exists()) {
                    containment.terminate(&mut child, child_id)?;
                    return child.wait().await;
                }
                tokio::time::sleep(Duration::from_millis(30)).await;
            }
        });
        match result.await {`);
  patch("aion-process/src/runner.rs",`output
                .lock()
                .expect("process output mutex should not be poisoned")
                .extend_from_slice(&buffer[..read]);`,`let mut data = output.lock().expect("output lock");
            let keep = read.min(1048576usize.saturating_sub(data.len()));
            data.extend_from_slice(&buffer[..keep]);`);
}
async function build() {
  const tmp=mkdtempSync(join(tmpdir(),"rc-assistant-"));
  try {
    const source=process.argv[2] ? readFileSync(resolve(process.argv[2])) :
      Buffer.from(await (await fetch("https://codeload.github.com/iOfficeAI/aionrs/tar.gz/refs/tags/v0.2.11")).arrayBuffer());
    if(createHash("sha256").update(source).digest("hex")!=="ea6b3d925c161a4662d5697c5ee1f64a24e3b9ba77ddf759f83047c7b0ff8528")
      throw Error("aionrs archive checksum mismatch");
    writeFileSync(join(tmp,"source.tar.gz"),source);
    execFileSync("tar",["-xzf","source.tar.gz"],{cwd:tmp});
    const cwd=join(tmp,"aionrs-0.2.11");
    restrict(cwd);
    execFileSync("cargo",["build","--locked","--release","-p","aion-cli"],{
      cwd,stdio:"inherit",env:{...process.env,CARGO_TARGET_DIR:join(tmp,"target")}});
    const bin=join(homedir(),".remoteCoding","bin");
    mkdirSync(bin,{recursive:true,mode:0o700});
    const ext=process.platform==="win32"?".exe":"";
    const dest=join(bin,"rc-aionrs"+ext);
    for(const name of ["LICENSE","NOTICE"]) if(existsSync(join(cwd,name)))
      copyFileSync(join(cwd,name),join(bin,"aionrs-"+name));
    copyFileSync(join(tmp,"target","release","aionrs"+ext),dest+".new");
    renameSync(dest+".new",dest);
    console.log("已安装智能助手执行引擎，请重启 RemoteCoding。");
  } finally { rmSync(tmp,{recursive:true,force:true}); }
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await build();
