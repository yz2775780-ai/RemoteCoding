// Modified by RemoteCoding contributors. See NOTICE.
(async () => {
  const text = decodeURIComponent(document.body.dataset.source);
  document.body.style.cssText = "margin:0;background:white;color:#182239;font:14px system-ui";
  try {
    if (/%%\s*\{|^\s*---|\bclick\s/i.test(text)) throw Error();
    mermaid.initialize({startOnLoad:false, securityLevel:"strict", maxEdges:150,
      suppressErrorRendering:true, htmlLabels:false, flowchart:{htmlLabels:false}});
    const {svg} = await mermaid.render("chart", text);
    const image = document.createElement("img");
    image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    image.alt = "Mermaid";
    image.style.cssText = "width:100%;height:100vh;object-fit:contain;cursor:zoom-in";
    image.onclick = () => { image.style.width = image.style.width === "100%" ? "180%" : "100%"; };
    document.body.replaceChildren(image);
  } catch { document.body.textContent = "图表无法显示，请查看下方源码。"; }
})();
