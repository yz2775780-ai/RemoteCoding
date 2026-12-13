import { el, action } from "./rich.mjs";

// Read document text and cached spreadsheet values only. No formulas, macros or external links.
async function office(bytes, word, host) {
  const { unzipSync, strFromU8 } = await import("./zip.js");
  let remaining = 8 * 1024 * 1024;
  const files = unzipSync(bytes, { filter(file) {
    const needed = word ? file.name === "word/document.xml"
      : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(file.name);
    if (!needed) return false;
    remaining -= file.originalSize;
    if (remaining < 0 || ![0,8].includes(file.compression)) throw Error("文档解压后过大或格式不支持");
    return true;
  }});
  function xml(name) {
    const source = strFromU8(files[name]);
    if (/<!DOCTYPE/i.test(source)) throw Error("不支持此文档结构");
    const doc = new DOMParser().parseFromString(source, "application/xml");
    if (doc.querySelector("parsererror")) throw Error("文档格式错误");
    return doc;
  }
  const elements = (parent, name) => Array.from(parent.getElementsByTagNameNS("*",name));
  const strings = parent => elements(parent,"t").map(t => t.textContent).join("");
  if (word) {
    const paragraphs = elements(xml("word/document.xml"), "p");
    host.append(el("small","Word · 文字预览"));
    for (const p of paragraphs.slice(0,1500)) host.append(el("p", strings(p)));
    if (paragraphs.length > 1500) host.append(el("p","仅显示前 1500 段"));
    return;
  }
  const shared = "xl/sharedStrings.xml";
  const values = files[shared] ? elements(xml(shared), "si").map(strings) : [];
  const sheets = Object.keys(files).filter(path => path.startsWith("xl/worksheets/"));
  if (!sheets.length) throw Error("没有可预览的工作表");
  const picker = el("select"), table = el("table");
  picker.setAttribute("aria-label","工作表");
  for (const path of sheets) picker.add(new Option(path.split("/").pop().replace(".xml",""),path));
  host.append(picker, el("p","仅显示每张表前 200 行、26 列的已存值"),table);
  picker.onchange = () => {
    table.replaceChildren();
    for (const row of elements(xml(picker.value), "row").slice(0,200)) {
      const tr = table.insertRow();
      for (const c of elements(row,"c").slice(0,26)) {
        const col = c.getAttribute("r")?.match(/^([A-Z]+)/)?.[1];
        if (col?.length > 1) continue;
        if (col) while (tr.cells.length < col.charCodeAt(0)-65) tr.insertCell();
        const value = elements(c,"v")[0]?.textContent ?? "";
        const type = c.getAttribute("t");
        tr.insertCell().textContent = type === "s" ? values[value] ?? "" : type === "inlineStr" ? strings(c) : value;
      }
    }
  };
  picker.onchange();
}

export async function showDocument(bytes, ext, host, signal) {
  if (ext !== "pdf") return office(bytes, ext === "docx", host);
  const pdf = await import("./pdf.mjs");
  if (signal.aborted) return;
  pdf.GlobalWorkerOptions.workerSrc = "./pdf.worker.mjs";
  const task = pdf.getDocument({data:bytes, isEvalSupported:false, maxImageSize:8000000, disableFontFace:true});
  signal.addEventListener("abort", () => task.destroy(), {once:true});
  const doc = await task.promise;
  const canvas = el("canvas"), status = el("span"), nav = el("header");
  let current = 1;
  const prev = action("上一页", () => draw(-1));
  const next = action("下一页", () => draw(1));
  nav.append(prev,status,next);
  host.append(nav,canvas);
  async function draw(step) {
    prev.disabled = next.disabled = true;
    current += step;
    status.textContent = current + " / " + doc.numPages;
    try {
      const page = await doc.getPage(current);
      const base = page.getViewport({scale:1});
      const viewport = page.getViewport({scale: Math.min(1600/base.width,2400/base.height)});
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      await page.render({canvasContext:canvas.getContext("2d"),viewport}).promise;
    } catch { status.textContent = "此页无法预览"; }
    prev.disabled = current === 1;
    next.disabled = current === doc.numPages;
  }
  await draw(0);
}
