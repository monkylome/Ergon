// mdview.js: shows the archive's .md files (report, sent, inputs) as a clean page instead of raw text.
// A small Markdown subset: headings, tables, bold, `code`, ``` blocks, lists, links, ---.
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const inline = (s) => esc(s)
  .replace(/`([^`]+)`/g, "<code>$1</code>")
  .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
  .replace(/\*([^*]+)\*/g, "<em>$1</em>")
  .replace(/\[([^\]]+)\]\((https?:[^)]+)\)/g, '<a href="$2">$1</a>');

export function mdToHtml(md, title = "Ergon") {
  const lines = String(md).replace(/\r/g, "").split("\n");
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (l.startsWith("```")) {
      const block = [];
      while (++i < lines.length && !lines[i].startsWith("```")) block.push(lines[i]);
      out.push(`<pre>${esc(block.join("\n"))}</pre>`);
    } else if (/^\|.*\|\s*$/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r) => r.trim().slice(1, -1).split("|").map((c) => c.trim());
      const body = rows.filter((r) => !/^\|[\s|:-]+\|\s*$/.test(r));
      const [head, ...rest] = body;
      out.push(`<table><thead><tr>${cells(head).map((c) => `<th>${inline(c)}</th>`).join("")}</tr></thead><tbody>` +
        rest.map((r) => `<tr>${cells(r).map((c) => `<td>${inline(c)}</td>`).join("")}</tr>`).join("") + "</tbody></table>");
    } else if (/^#{1,4} /.test(l)) {
      const n = l.match(/^#+/)[0].length;
      out.push(`<h${n}>${inline(l.slice(n + 1))}</h${n}>`);
    } else if (/^\s*[-*] /.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*[-*] /.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*] /, ""));
      i--;
      out.push(`<ul>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ul>`);
    } else if (/^\s*\d+\. /.test(l)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\. /.test(lines[i])) items.push(lines[i++].replace(/^\s*\d+\. /, ""));
      i--;
      out.push(`<ol>${items.map((x) => `<li>${inline(x)}</li>`).join("")}</ol>`);
    } else if (/^---+\s*$/.test(l)) out.push("<hr>");
    else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>
  :root { color-scheme: light; }
  body { font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, sans-serif; color:#1d1d1f; background:#f6f6f4; margin:0; }
  main { max-width: 880px; margin: 40px auto; background:#fff; padding: 36px 44px; border-radius: 14px; box-shadow: 0 1px 3px rgba(0,0,0,.06); }
  .brand { font-size:12px; letter-spacing:.12em; text-transform:uppercase; color:#2f9e5b; font-weight:600; margin-bottom:6px; }
  h1 { font-size: 24px; margin: 0 0 18px; } h2 { font-size: 18px; margin: 28px 0 10px; } h3 { font-size: 15px; margin: 22px 0 8px; }
  p { margin: 6px 0; } hr { border:0; border-top:1px solid #e6e6e3; margin: 22px 0; }
  table { border-collapse: collapse; width: 100%; margin: 10px 0 16px; font-size: 14px; }
  th { text-align:left; font-weight:600; color:#6b6b6b; font-size:12px; text-transform:uppercase; letter-spacing:.04em; border-bottom:1px solid #e6e6e3; padding:8px 10px; }
  td { border-bottom:1px solid #f0f0ee; padding:8px 10px; vertical-align: top; }
  code { font: 13px ui-monospace, Menlo, monospace; background:#f2f2ef; padding:1px 5px; border-radius:5px; }
  pre { font-family: inherit; font-size: 14px; line-height: 1.6; background:#f7f7f5; border:1px solid #ecece8; padding:14px 16px; border-radius:10px; white-space: pre-wrap; }
  @media print { body { background:#fff; } main { box-shadow:none; margin:0; } }
</style></head><body><main><div class="brand">Ergon</div>${out.join("\n")}</main></body></html>`;
}
