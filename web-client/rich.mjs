export function el(tag, text, cls) {
  const n = document.createElement(tag);
  if (text != null) n.textContent = text;
  if (cls) n.className = cls;
  return n;
}

export function action(label, run) {
  const b = el("button", label);
  b.type = "button";
  b.onclick = run;
  return b;
}

function requestPreview(node, detail) {
  node.dispatchEvent(new CustomEvent("preview", { bubbles:true, detail }));
}

export function fileCard(path, label) {
  let local;
  try { local = decodeURIComponent(path.replace(/^(sandbox:|file:\/\/)/, "").split("#")[0]); }
  catch { return null; }
  if (/^[a-z]+:/i.test(local) || local.startsWith("//") || !/\.(png|jpe?g|gif|webp|svg|pdf|docx|xlsx|html?|md|txt|csv|json|[cm]?js|ts|tsx|css|py|go|rs|java|sh|log)$/i.test(local)) return null;
  const name = local.split("/").pop();
  const card = action("", () => requestPreview(card, {path:local, name}));
  card.className = "file-card";
  card.title = local;
  card.append(el("b", name.split(".").pop().toUpperCase()), el("span", label && label !== name ? label + " · " + name : name), el("small","预览 ↗"));
  return card;
}

export function formula(text, display) {
  const box = el(display ? "div" : "span", text, "formula");
  if (globalThis.katex && text.length <= 5000) {
    try { katex.render(text, box, { displayMode:display, trust:false, maxSize:12, maxExpand:400 }); }
    catch { box.textContent = text; }
  }
  return box;
}

export function highlight(pre, language) {
  const data = pre.textContent;
  if (!globalThis.hljs || !language || data.length > 60000 || !hljs.getLanguage(language)) return;
  // Only the highlighter's escaped output is inserted as markup.
  pre.innerHTML = hljs.highlight(data, { language, ignoreIllegals:true }).value;
}

function diagram(text) {
  const frame = el("iframe");
  frame.title = "Mermaid 图表";
  frame.loading = "lazy";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.className = "diagram";
  // Use an opaque origin with no access to chat, storage or networking APIs.
  const source = encodeURIComponent(text);
  frame.srcdoc = '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src ' +
    location.origin + '; style-src \'unsafe-inline\'; img-src data:"><body data-source="' + source +
    '"><script src="./mermaid.js"></script><script src="./diagram.js"></script>';
  return frame;
}

export function decorateCode(block, token, complete) {
  const lang = (token.lang || "").split(/\s/)[0].toLowerCase();
  const text = token.text;
  if (["latex","math","tex"].includes(lang)) return formula(text, true);
  const wrap = el("div", null, "code-block");
  const bar = el("div", null, "code-tools");
  bar.append(el("b", lang || "代码"));
  if (lang === "html") bar.append(action("预览", () => requestPreview(bar, { name:"preview.html", text })));
  const copy = action("复制", async () => {
    try { await navigator.clipboard.writeText(text); copy.textContent = "已复制"; }
    catch { copy.textContent = "请手动复制"; }
    setTimeout(() => { copy.textContent = "复制"; }, 1700);
  });
  bar.append(copy);
  if (complete && lang === "mermaid" && text.length <= 16000) {
    wrap.append(diagram(text));
    block.hidden = true;
    const toggle = action("查看源码", () => {
      block.hidden = !block.hidden;
      toggle.textContent = block.hidden ? "查看源码" : "隐藏源码";
    });
    bar.insertBefore(toggle,copy);
  }
  if (complete) {
    if (block.matches("pre")) highlight(block, lang);
    else block.querySelectorAll("pre").forEach(p => highlight(p, lang));
  }
  wrap.append(bar, block);
  return wrap;
}
