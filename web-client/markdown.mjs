import { Marked } from "./marked.esm.js";
import { decorateCode, fileCard, formula } from "./rich.mjs";

const markdown = new Marked({ gfm:true, breaks:true, extensions:[{
  name:"formula", level:"inline",
  start:src => src.indexOf("$"),
  tokenizer(src) {
    const match = /^\$\$([\s\S]+?)\$\$|^\$([^\s$](?:[^$\n]*?[^\s$])?)\$(?!\d)/.exec(src);
    if (match) return { type:"formula", raw:match[0], text:match[1] || match[2], display:!!match[1] };
  },
}] });

function node(tag, ...children) {
  const el = document.createElement(tag);
  el.append(...children);
  return el;
}

// Marked escapes inline text for HTML. Decode only its escapes into text nodes.
function plain(text) {
  const entities = { amp:"&", lt:"<", gt:">", quot:'"', "#39":"'" };
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, key) => entities[key]);
}

function snippet(token) {
  const lines = token.text.split("\n");
  const code = node("pre", token.text);
  if (lines.length <= 8) return code;
  const preview = node("pre", lines.slice(0, 5).join("\n"));
  preview.className = "preview";
  const title = (token.lang || "代码") + " · " + lines.length + " 行";
  const block = node("details", node("summary", node("span", title), preview), code);
  block.className = "snippet";
  return block;
}

function table(token) {
  function row(cells, tag) {
    return node("tr", ...cells.map((cell, i) => {
      const el = node(tag, render(cell.tokens));
      if (token.align[i]) el.style.textAlign = token.align[i];
      return el;
    }));
  }
  const body = node("tbody");
  for (const cells of token.rows) body.append(row(cells, "td"));
  const wrap = node("div", node("table", node("thead", row(token.header, "th")), body));
  wrap.className = "table-scroll";
  wrap.tabIndex = 0;
  return wrap;
}

function render(tokens, complete = true) {
  const result = document.createDocumentFragment();
  for (const t of tokens) {
    switch (t.type) {
    case "space": case "def": break;
    case "paragraph": result.append(node("p", render(t.tokens))); break;
    case "heading": result.append(node("h" + Math.min(6, t.depth + 1), render(t.tokens))); break;
    case "blockquote": case "em": case "strong": case "del":
      result.append(node(t.type, render(t.tokens))); break;
    case "br": case "hr": result.append(node(t.type)); break;
    case "text": result.append(t.tokens ? render(t.tokens) : plain(t.text)); break;
    case "escape": result.append(plain(t.text)); break;
    case "codespan": result.append(node("code", plain(t.text))); break;
    case "formula": result.append(formula(t.text, t.display)); break;
    case "code": result.append(decorateCode(snippet(t), t, complete)); break;
    case "table": result.append(table(t)); break;
    case "list": {
      const list = node(t.ordered ? "ol" : "ul");
      if (t.ordered) list.start = t.start;
      for (const entry of t.items) {
        const item = node("li", render(entry.tokens));
        if (entry.task) item.prepend(entry.checked ? "☑ " : "☐ ");
        list.append(item);
      }
      result.append(list);
      break;
    }
    case "link": case "image": {
      const label = t.type === "image" ? plain(t.text || "图片") : render(t.tokens);
      const card = fileCard(t.href, t.text);
      if (card) { result.append(card); break; }
      let url;
      try { url = new URL(t.href); } catch { /* Keep local paths as text. */ }
      if (url && ["https:", "http:"].includes(url.protocol)) {
        const link = node("a", label);
        link.href = url.href;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        result.append(link);
      } else result.append(label);
      break;
    }
    default: result.append(t.raw);
    }
  }
  return result;
}

export function renderAnswer(row, text, complete = true) {
  const previous = Array.from(row.querySelectorAll("details"), el => ({open:el.open, scroll:el.lastElementChild.scrollTop}));
  const tables = Array.from(row.querySelectorAll(".table-scroll"), el => el.scrollLeft);
  row.classList.add("answer");
  try {
    const rendered = render(markdown.lexer(text), complete);
    rendered.querySelectorAll(".file-card + br").forEach(br => br.remove());
    row.replaceChildren(rendered);
  } catch {
    row.replaceChildren(node("pre", text));
    return;
  }
  row.querySelectorAll("details").forEach((block, i) => {
    if (!previous[i]?.open) return;
    block.open = true;
    block.lastElementChild.scrollTop = previous[i].scroll;
  });
  row.querySelectorAll(".table-scroll").forEach((wrap, i) => {
    wrap.scrollLeft = tables[i] || 0;
  });
}
