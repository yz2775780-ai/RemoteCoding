import { el, action, highlight } from "./rich.mjs";
import { renderAnswer } from "./markdown.mjs";

function staticHTML(text) {
  const frame = el("iframe");
  frame.title = "静态网页";
  frame.setAttribute("sandbox", "");
  const inert = el("template");
  inert.innerHTML = text;
  inert.content.querySelectorAll("script,iframe,object,embed,meta,base,link,form,svg,template").forEach(n => n.remove());
  for (const tag of inert.content.querySelectorAll("*")) {
    for (const attr of Array.from(tag.attributes)) {
      if (!/^(style|class|id|title|alt|colspan|rowspan|type|placeholder|value)$/i.test(attr.name)) tag.removeAttribute(attr.name);
    }
  }
  frame.srcdoc = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; form-action \'none\'; base-uri \'none\'"><style>body{background:white;color:#222}</style>' + inert.innerHTML;
  return frame;
}

export function installPreview(read) {
  const viewer = document.querySelector("#viewer");
  const link = viewer.querySelector("a");
  const body = viewer.querySelector("section");
  let active;
  function clear() {
    active?.abort();
    if (link.hasAttribute("href")) URL.revokeObjectURL(link.href);
    link.removeAttribute("href");
    link.hidden = true;
    body.replaceChildren();
  }
  viewer.querySelector("button").onclick = () => viewer.close();
  viewer.onclose = () => { if (!viewer.open) clear(); };
  document.addEventListener("preview", async event => {
    clear();
    const { name, path, text } = event.detail;
    const request = active = new AbortController();
    const ext = name.split(".").pop().toLowerCase();
    const image = /^(png|jpe?g|gif|webp|svg)$/.test(ext);
    const documentPreview = /^(pdf|docx|xlsx)$/.test(ext);
    const host = el("div", "正在读取…", "preview-content");
    viewer.querySelector("h2").textContent = name;
    body.append(host);
    if (!viewer.open) viewer.showModal();
    try {
      const result = path ? await read(image ? "workspace/readImage" : "workspace/readFile", {path, documentPreview}) : {content:text};
      if (request.signal.aborted) return;
      const bytes = result.dataBase64 ? Uint8Array.from(atob(result.dataBase64), c => c.charCodeAt(0)) : null;
      if (!bytes && typeof result.content !== "string") throw Error("无可用内容");
      const blob = new Blob([bytes ?? result.content], {type:image ? result.mimeType : "application/octet-stream"});
      link.href = URL.createObjectURL(blob);
      link.download = result.fileName || name;
      link.hidden = false;
      host.replaceChildren();
      if (image) {
        const img = el("img");
        img.alt = name;
        img.src = link.href;
        img.onclick = () => img.classList.toggle("zoomed");
        host.append(img);
      } else if (documentPreview) {
        const { showDocument } = await import("./document.mjs");
        if (!request.signal.aborted) await showDocument(bytes,ext,host,request.signal);
      } else if (ext === "md") {
        const article = el("article");
        host.append(article);
        renderAnswer(article, result.content);
      } else {
        const code = el("pre",result.content);
        highlight(code,ext);
        if (/^html?$/.test(ext)) {
          const frame = staticHTML(result.content);
          code.hidden = true;
          const toggle = action("查看源码", () => {
            frame.hidden = !frame.hidden;
            code.hidden = !frame.hidden;
            toggle.textContent = frame.hidden ? "静态预览" : "查看源码";
          });
          host.append(toggle,frame);
        }
        host.append(code);
      }
    } catch (error) {
      host.replaceChildren(el("p","无法预览 · " + error.message));
    }
  });
  return () => { viewer.close(); clear(); };
}
