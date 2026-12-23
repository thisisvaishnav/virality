import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "vite";

// Produce a standalone HTML file rather than requiring a running local API or web server.
export async function buildPreview540({ outputPath = "dist/preview-540.html", initialPreview } = {}) {
const result = await build({
  base: "./",
  build: {
    write: false, assetsInlineLimit: Infinity, cssCodeSplit: false,
    rollupOptions: { input: "preview-540.html" }
  }
});
const outputs = Array.isArray(result) ? result.flatMap(item => item.output) : result.output;
const htmlAsset = outputs.find(item => item.fileName === "preview-540.html");
const entry = outputs.find(item => item.type === "chunk" && item.isEntry);
const css = outputs.filter(item => item.type === "asset" && item.fileName.endsWith(".css"));
if (!htmlAsset || htmlAsset.type !== "asset" || !entry) throw new Error("Missing preview build output");
if (outputs.some(item => item !== entry && item !== htmlAsset && !css.includes(item))) {
  throw new Error("Preview build contains extra files which cannot be opened offline");
}
let html = String(htmlAsset.source);
html = html.replace(/<script\b[^>]*\bsrc="[^"]+"[^>]*><\/script>/, () =>
  `<script type="module">${entry.code.replace(/<\/script/gi, "<\\/script")}</script>`);
html = html.replace(/<link\b[^>]*rel="stylesheet"[^>]*>/g, "");
html = html.replace("</head>", () => `<style>${css.map(item => String(item.source)).join("\n").replace(/<\/style/gi, "<\\/style")}</style></head>`);
if (/<script\b[^>]*\bsrc=|<link\b[^>]*rel="stylesheet"/.test(html) || !html.includes("<script type=\"module\">")) {
  throw new Error("Preview bundle still requires an external script or stylesheet");
}
if (initialPreview) {
  const json = JSON.stringify(initialPreview).replace(/</g, "\\u003c");
  html = html.replace("</head>", () => `<script id="local-preview-data" type="application/json">${json}</script></head>`);
}
await mkdir(dirname(outputPath), { recursive: true });
await writeFile(outputPath, html, { mode: 0o600 });
console.log(`Open ${outputPath} in your browser.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await buildPreview540();
