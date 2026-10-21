import { markdownToHtml } from "satteri";
import type { Artifact, Config, Rendered } from "./types.ts";

// Rendered content is always embedded via a sandboxed iframe. HTML artifacts
// and static folders run scripts by default; other kinds stay blocked.
export const FRAME_CSP =
  "default-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; media-src 'self'; script-src 'none'";

export const FRAME_CSP_SCRIPTS =
  "default-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; media-src 'self'; script-src 'unsafe-inline' 'self'; connect-src 'self'";

/** Only the two mermaid script tags carry the nonce; injected scripts stay blocked. */
export function mermaidCsp(nonce: string): string {
  return `default-src 'none'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; script-src 'nonce-${nonce}'; sandbox ${SANDBOX_BASE} allow-scripts`;
}

type RendererCarrier = Pick<Artifact, "kind" | "renderer">;
type ScriptConfig = Pick<Config, "stripScripts">;

export function allowsScripts(artifact: RendererCarrier, config: ScriptConfig): boolean {
  if (config.stripScripts) return false;
  const override = artifact.renderer?.options?.allowScripts;
  if (typeof override === "boolean") return override;
  return artifact.kind === "html" || artifact.kind === "static-folder";
}

export function cspFor(artifact: RendererCarrier, config: ScriptConfig): string {
  const policy = allowsScripts(artifact, config) ? FRAME_CSP_SCRIPTS : FRAME_CSP;
  return `${policy}; sandbox ${sandboxFor(artifact, config)}`;
}

// Popups escape the sandbox so external links can open in a real tab
// (framed navigation is refused by most sites). Scripts never grant the frame
// same-origin access.
// Top navigation (click-gated) lets folder listings move the address bar
// so reload keeps the place.
const SANDBOX_BASE =
  "allow-downloads allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation";

export function sandboxFor(artifact: RendererCarrier, config: ScriptConfig): string {
  return allowsScripts(artifact, config) ? `${SANDBOX_BASE} allow-scripts` : SANDBOX_BASE;
}

export async function renderArtifact(artifact: Artifact, raw: Buffer): Promise<Rendered> {
  switch (artifact.kind) {
    case "markdown":
    case "mdx":
      return renderMarkdown(raw.toString("utf8"));
    case "html":
      return { body: raw.toString("utf8"), contentType: "text/html; charset=utf-8" };
    case "svg":
      return { body: raw.toString("utf8"), contentType: "image/svg+xml" };
    case "image":
      return docShell(
        artifact.title,
        `<div class="center"><img src="/raw/${artifact.id}" alt="${escapeHtml(artifact.title)}"></div>`
      );
    case "json":
      return renderJson(raw.toString("utf8"), artifact.title);
    case "csv":
      return renderCsv(raw.toString("utf8"), artifact.title);
    case "binary":
      return docShell(
        artifact.title,
        `<p class="muted">Binary artifact (${artifact.mimeType}, ${artifact.sizeBytes} bytes) — <a href="/raw/${artifact.id}">download raw</a></p>`
      );
    default:
      return docShell(artifact.title, `<pre>${escapeHtml(raw.toString("utf8"))}</pre>`);
  }
}

export function hasMermaid(md: string): boolean {
  return /^```mermaid\s*$/m.test(md);
}

/**
 * With a nonce, mermaid blocks become live diagrams: the frame gets our
 * vendored mermaid.js + init, both nonce-gated by CSP so markdown-injected
 * scripts still never run. Without a nonce they stay plain code blocks.
 */
export async function renderMarkdown(md: string, mermaidNonce?: string): Promise<Rendered> {
  const { html } = await markdownToHtml(md, { features: { gfm: true, frontmatter: true } });
  let body = externalLinksInNewTab(html);
  let scripts = "";
  if (mermaidNonce && hasMermaid(md)) {
    body = body.replace(
      /<pre><code class="language-mermaid">([\s\S]*?)<\/code><\/pre>/g,
      `<pre class="mermaid">$1</pre>`
    );
    scripts = `
<script nonce="${mermaidNonce}" src="/vendor/mermaid.js"></script>
<script nonce="${mermaidNonce}">mermaid.initialize({ startOnLoad: true, securityLevel: "strict", theme: matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "default" });</script>`;
  }
  return docShell("", `<article class="prose">${body}</article>${scripts}`);
}

function externalLinksInNewTab(html: string): string {
  return html.replace(/<a href="(https?:\/\/[^"]+)">/g, '<a href="$1" target="_blank" rel="noopener">');
}

export function renderJson(text: string, title: string): Rendered {
  let pretty: string;
  try {
    pretty = JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    pretty = text;
  }
  return docShell(title, `<pre>${escapeHtml(pretty)}</pre>`);
}

export function renderCsv(text: string, title: string): Rendered {
  const rows = parseCsv(text);
  if (rows.length === 0) return docShell(title, `<p class="muted">Empty CSV</p>`);
  const [head, ...body] = rows;
  const thead = `<tr>${head!.map((c) => `<th>${escapeHtml(c)}</th>`).join("")}</tr>`;
  const tbody = body
    .map((r) => `<tr>${r.map((c) => `<td>${escapeHtml(c)}</td>`).join("")}</tr>`)
    .join("\n");
  return docShell(title, `<table><thead>${thead}</thead><tbody>${tbody}</tbody></table>`);
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') inQuotes = false;
      else field += ch;
    } else if (ch === '"') inQuotes = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export function escapeHtml(s: unknown): string {
  return String(s)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const DOC_CSS = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 2rem; font: 16px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
         background: light-dark(#ffffff, #16161a); color: light-dark(#1a1a1e, #e8e8ec); }
  .prose, pre, table, .listing { max-width: 52rem; margin-inline: auto; }
  h1, h2, h3 { line-height: 1.25; }
  a { color: light-dark(#0b62d6, #7ab8ff); }
  pre { background: light-dark(#f5f5f7, #202027); padding: 1rem; border-radius: 8px; overflow-x: auto;
        font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; }
  code { background: light-dark(#f0f0f3, #26262e); padding: 0.1em 0.35em; border-radius: 4px;
         font: 0.9em ui-monospace, SFMono-Regular, Menlo, monospace; }
  pre code { background: none; padding: 0; }
  table { border-collapse: collapse; width: 100%; }
  th, td { border: 1px solid light-dark(#dcdce2, #33333c); padding: 0.4rem 0.7rem; text-align: left; }
  th { background: light-dark(#f5f5f7, #202027); }
  img { max-width: 100%; }
  blockquote { border-left: 3px solid light-dark(#dcdce2, #44444e); margin-left: 0; padding-left: 1rem;
               color: light-dark(#555560, #a8a8b2); }
  .center { display: grid; place-items: center; min-height: 80vh; }
  .muted { color: light-dark(#777782, #8b8b96); }
  .listing { list-style: none; padding: 0; font: 14px/2 ui-monospace, SFMono-Regular, Menlo, monospace; }
  .listing .size { float: right; color: light-dark(#777782, #8b8b96); }
  input[type=checkbox] { accent-color: #0b62d6; }
  @media (max-width: 640px) {
    body { padding: 1rem 0.9rem; }
    table { display: block; overflow-x: auto; }
  }
`;

export function htmlDoc(title: string, css: string, bodyHtml: string, bodyAttrs = ""): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
${title ? `<title>${escapeHtml(title)}</title>` : ""}
<style>${css}</style>
</head>
<body${bodyAttrs ? ` ${bodyAttrs}` : ""}>
${bodyHtml}
</body>
</html>`;
}

export function docShell(title: string, bodyHtml: string): Rendered {
  return { body: htmlDoc(title, DOC_CSS, bodyHtml), contentType: "text/html; charset=utf-8" };
}
