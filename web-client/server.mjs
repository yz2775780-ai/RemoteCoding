import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { readFile, realpath } from "node:fs/promises";
import { extname } from "node:path";

const assets = new Map(Object.entries({
  "highlight.js":"@highlightjs/cdn-assets/highlight.min.js",
  "mermaid.js":"mermaid/dist/mermaid.min.js",
  "katex.js":"katex/dist/katex.min.js", "katex.css":"katex/dist/katex.min.css",
  "zip.js":"fflate/esm/browser.js",
  "pdf.mjs":"pdfjs-dist/build/pdf.min.mjs","pdf.worker.mjs":"pdfjs-dist/build/pdf.worker.min.mjs",
}));
const files = new Set(["control.mjs", "admin.mjs", "local.mjs", "thread-menu.mjs", "model-effort.mjs", "rich.mjs", "preview.mjs", "document.mjs", "activity.mjs", "diagram.js", "rich.css","index.html", "app.css", "theme.js", "app.mjs", "connection.mjs", "scanner.mjs",
  "secure-transport.mjs", "timeline.mjs", "markdown.mjs", "manifest.webmanifest", "icon.svg"]);
const mime = { ".woff2":"font/woff2", ".html": "text/html", ".mjs": "text/javascript", ".js": "text/javascript",
  ".css": "text/css", ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json" };

export async function serve(req, res, local = false) {
  const path = !local && req.url.split("?")[0] === "/admin" ? "admin.html" : req.url.split("?")[0].slice(1) || "index.html";
  const asset = assets.get(path) || (/^fonts\/KaTeX_[\w-]+\.woff2$/.test(path) && "katex/dist/" + path);
  const file = asset ? "node_modules/" + asset : path === "jsQR.js" ? "node_modules/jsqr/dist/jsQR.js"
    : path === "marked.esm.js" ? "node_modules/marked/lib/marked.esm.js"
    : path === "nacl-fast.min.js" ? "node_modules/tweetnacl/nacl-fast.min.js" : path;
  if (((local || path !== "admin.html") && !files.has(path) && file === path) || !["GET", "HEAD"].includes(req.method)) {
    res.writeHead(404).end();
    return;
  }
  try {
    let data = await readFile(new URL(file, import.meta.url));
    if (local && file === "index.html") {
      data = data.toString().replace("<html ", '<html data-local="true" ').replace('<main id="pair">','<main id="pair" hidden>');
    }
    res.writeHead(200, {
      "Content-Type": mime[extname(file)] + "; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Permissions-Policy": "camera=(self), microphone=(), geolocation=()",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self' wss: ws://127.0.0.1:* ws://localhost:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
    }).end(data);
  } catch {
    res.writeHead(500).end("Missing asset. Run npm ci in web-client.");
  }
}
if (process.argv[1] && pathToFileURL(await realpath(process.argv[1])).href === import.meta.url) {
  const server = createServer((req, res) => serve(req, res));
  server.listen(Number(process.env.PORT || 8787), "127.0.0.1", () => {
    console.log("RemoteCoding http://127.0.0.1:" + server.address().port);
  });
}
