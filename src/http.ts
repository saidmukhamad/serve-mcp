import { Hono, type Context } from "hono";
import { serve, type ServerType } from "@hono/node-server";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { detectMime, FOLDER_INDEXES } from "./kinds.ts";
import { advertiseHost, baseUrlOf } from "./config.ts";
import { isCgnat, resolveTailnetDnsName } from "./tailnet.ts";
import { writeServerInfo } from "./server-info.ts";
import { artifactWithUrls, publicationWithUrls, type Registry } from "./registry.ts";
import type { ArtifactStore } from "./store.ts";
import type { Artifact, Config, Publication, SourceContext } from "./types.ts";
import {
  renderArtifact,
  renderMarkdown,
  renderCsv,
  renderJson,
  cspFor,
  sandboxFor,
  escapeHtml,
  docShell,
  htmlDoc,
  hasMermaid,
  mermaidCsp,
  FRAME_CSP,
} from "./render.ts";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const MERMAID_JS = createRequire(import.meta.url).resolve("mermaid/dist/mermaid.min.js");
import { StreamableHTTPTransport } from "@hono/mcp";
import { createMcpServer, packageVersion, type Deps } from "./mcp.ts";

export type { Deps };

const SHELL_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-src 'self'; connect-src 'self'";

function send(c: Context, body: string | Buffer, contentType: string) {
  c.header("Content-Type", contentType);
  return typeof body === "string" ? c.body(body) : c.body(body as Uint8Array<ArrayBuffer>);
}

export function createApp({ registry, store, config }: Deps): Hono {
  const app = new Hono();
  const base = () => baseUrlOf(config);

  const artifactHasMermaid = (artifact: Artifact) =>
    (artifact.kind === "markdown" || artifact.kind === "mdx") &&
    hasMermaid(store.readSource(artifact.id, artifact.filename).toString("utf8"));
  const shellSandbox = (artifact: Artifact) => {
    const sb = sandboxFor(artifact, config);
    if (sb.includes("allow-scripts") || !artifactHasMermaid(artifact)) return sb;
    return `${sb} allow-scripts`;
  };

  app.use("*", async (c, next) => {
    await next();
    c.header("X-Content-Type-Options", "nosniff");
  });

  app.get("/", (c) => {
    const q = c.req.query("q") || undefined;
    const { publications } = registry.listPublications({ query: q, limit: 200 });
    c.header("Content-Security-Policy", SHELL_CSP);
    return c.html(galleryPage(publications, q));
  });

  app.get("/p/:slug", (c) => {
    const pub = registry.getPublication(c.req.param("slug"));
    if (!pub) return c.text("publication not found", 404);
    const artifact = registry.getArtifact(pub.latestArtifactId)!;
    c.header("Content-Security-Policy", SHELL_CSP);
    return c.html(shellPage(pub, artifact, shellSandbox(artifact), { search: new URL(c.req.url).search }));
  });

  // Deep link into a served folder: reload/share keeps the place you navigated to.
  app.on("GET", ["/p/:slug/f/*", "/p/:slug/r/:artifactId/f/*"], (c) => {
    const pub = registry.getPublication(c.req.param("slug"));
    if (!pub) return c.text("publication not found", 404);
    const revisionId = c.req.param("artifactId");
    const artifact = registry.getArtifact(revisionId ?? pub.latestArtifactId);
    if (!artifact || artifact.publicationId !== pub.id) return c.text("revision not found", 404);
    if (artifact.kind !== "static-folder") return c.redirect(`/p/${pub.slug}`);
    const url = new URL(c.req.url);
    const rawRel = url.pathname.split("/").slice(revisionId ? 6 : 4).join("/");
    let rel: string;
    try { rel = decodeURIComponent(rawRel); }
    catch { return c.text("invalid path", 400); }
    const entry = store.statFolderPath(artifact.id, rel === "" ? "." : rel);
    if (!entry) return c.text("not found", 404);
    const search = url.search;
    if (entry.type === "dir" && rawRel && !rawRel.endsWith("/")) return c.redirect(`${url.pathname}/${search}`);
    c.header("Content-Security-Policy", SHELL_CSP);
    return c.html(shellPage(pub, artifact, shellSandbox(artifact), { subpath: rawRel, isRevision: !!revisionId, search }));
  });

  app.get("/p/:slug/r/:artifactId", (c) => {
    const pub = registry.getPublication(c.req.param("slug"));
    const artifact = registry.getArtifact(c.req.param("artifactId"));
    if (!pub || !artifact || artifact.publicationId !== pub.id) return c.text("revision not found", 404);
    c.header("Content-Security-Policy", SHELL_CSP);
    return c.html(shellPage(pub, artifact, shellSandbox(artifact), { isRevision: true, search: new URL(c.req.url).search }));
  });

  app.get("/frame/:artifactId", async (c) => {
    const artifact = registry.getArtifact(c.req.param("artifactId"));
    if (!artifact) return c.text("artifact not found", 404);
    if (artifact.kind === "static-folder") return c.redirect(`/frame/${artifact.id}/`);
    const raw = store.readSource(artifact.id, artifact.filename);
    if ((artifact.kind === "markdown" || artifact.kind === "mdx") && hasMermaid(raw.toString("utf8"))) {
      const nonce = randomUUID();
      const { body, contentType } = await renderMarkdown(raw.toString("utf8"), nonce);
      c.header("Content-Security-Policy", mermaidCsp(nonce));
      return send(c, body, contentType);
    }
    const { body, contentType } = await renderArtifact(artifact, raw);
    c.header("Content-Security-Policy", cspFor(artifact, config));
    return send(c, body, contentType);
  });

  app.get("/frame/:artifactId/*", async (c) => {
    const artifact = registry.getArtifact(c.req.param("artifactId"));
    if (!artifact || artifact.kind !== "static-folder") return c.text("not found", 404);
    // The shell deliberately omits allow-same-origin, so its frame has the opaque
    // `null` origin. Let that frame read its own folder without opening shelf APIs
    // or credentials to ordinary web origins.
    if (c.req.header("Origin") === "null") {
      c.header("Access-Control-Allow-Origin", "null");
      c.header("Vary", "Origin");
    }
    let rel: string;
    try { rel = decodeURIComponent(new URL(c.req.url).pathname.split("/").slice(3).join("/")); }
    catch { return c.text("invalid path", 400); }
    const entry = store.statFolderPath(artifact.id, rel === "" ? "." : rel);
    if (!entry) return c.text("not found", 404);
    c.header("Content-Security-Policy", cspFor(artifact, config));

    if (entry.type === "dir") {
      if (rel !== "" && !rel.endsWith("/")) return c.redirect(`${new URL(c.req.url).pathname}/${new URL(c.req.url).search}`);
      for (const index of FOLDER_INDEXES) {
        const candidate = path.join(entry.abs, index);
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return serveFolderFile(c, candidate);
        }
      }
      const owner = registry.getPublication(artifact.publicationId);
      const { body, contentType } = docShell(
        artifact.title,
        listingHtml(rel, store.listFolder(artifact.id, rel === "" ? "." : rel), owner ? `/p/${owner.slug}/f` : undefined)
      );
      return send(c, body, contentType);
    }
    return serveFolderFile(c, entry.abs);
  });

  async function serveFolderFile(c: Context, abs: string) {
    const name = path.basename(abs);
    const wantsRaw = c.req.query("raw") !== undefined;
    const rendered = wantsRaw
      ? null
      : /\.(md|markdown)$/i.test(name)
        ? await renderMarkdown(fs.readFileSync(abs, "utf8"))
        : /\.csv$/i.test(name)
          ? renderCsv(fs.readFileSync(abs, "utf8"), name)
          : /\.json$/i.test(name)
            ? renderJson(fs.readFileSync(abs, "utf8"), name)
            : null;
    if (rendered) {
      const withRawLink = rendered.body.replace(
        "</body>",
        `<p class="muted" style="text-align:center"><a href="?raw" download>download ${escapeHtml(name)}</a></p></body>`
      );
      return send(c, withRawLink, rendered.contentType);
    }
    if (wantsRaw) c.header("Content-Disposition", `attachment; filename="${name.replace(/[^\w.\-]/g, "_")}"`);
    return send(c, fs.readFileSync(abs), detectMime(name));
  }

  app.get("/raw/:artifactId", (c) => {
    const artifact = registry.getArtifact(c.req.param("artifactId"));
    if (!artifact) return c.text("artifact not found", 404);
    if (artifact.kind === "static-folder" && artifact.filename === "files") {
      return c.redirect(`/frame/${artifact.id}/`);
    }
    const raw = store.readSource(artifact.id, artifact.filename);
    c.header("Content-Security-Policy", FRAME_CSP);
    const mime = artifact.mimeType === "text/html" ? "text/plain; charset=utf-8" : artifact.mimeType;
    return send(c, raw, mime);
  });

  app.on("GET", ["/meta/:id", "/api/artifacts/:id"], (c) => {
    const artifact = registry.getArtifact(c.req.param("id"));
    if (!artifact) return c.json({ error: "artifact not found" }, 404);
    return c.json(artifactWithUrls(artifact, base()));
  });

  app.get("/api/publications", (c) => {
    const { publications, nextCursor } = registry.listPublications({
      query: c.req.query("q") || undefined,
      limit: Number(c.req.query("limit") ?? 50),
      cursor: c.req.query("cursor") || undefined,
    });
    return c.json({
      publications: publications.map((p) => publicationWithUrls(p, base())),
      nextCursor,
    });
  });

  app.delete("/api/publications/:slug", (c) => {
    const ids = registry.deletePublication(c.req.param("slug"));
    if (!ids) return c.json({ error: "publication not found" }, 404);
    for (const id of ids) store.remove(id);
    return c.json({ deleted: c.req.param("slug"), revisions: ids.length });
  });

  app.get("/vendor/mermaid.js", (c) => {
    c.header("Cache-Control", "public, max-age=86400");
    return send(c, fs.readFileSync(MERMAID_JS), "text/javascript; charset=utf-8");
  });

  app.get("/healthz", (c) => c.json({ ok: true, name: "serve-mcp", version: packageVersion() }));

  // MCP over HTTP: lets other machines add this shelf as an MCP server
  // (claude mcp add --transport http shelf <baseUrl>/mcp). Stateless — one
  // transport per request.
  app.all("/mcp", async (c) => {
    const transport = new StreamableHTTPTransport({ sessionIdGenerator: undefined });
    const mcp = createMcpServer({ registry, store, config });
    await mcp.connect(transport);
    return (await transport.handleRequest(c)) ?? c.body(null, 406);
  });

  return app;
}

// Binds config.port, or an ephemeral port when null. Resolves to null only
// when an explicit port is taken — another serve-mcp is serving the shelf.
export function startHttp(deps: Deps): Promise<{ server: ServerType; baseUrl: string } | null> {
  const { config } = deps;
  const app = createApp(deps);
  return new Promise((resolve, reject) => {
    const server = serve({ fetch: app.fetch, hostname: config.host, port: config.port ?? 0 }, (addr) => {
      void (async () => {
        let host = advertiseHost(config.host);
        // A tailnet IP usually has a MagicDNS name — advertise that instead.
        if (!config.baseUrlExplicit && isCgnat(host)) host = (await resolveTailnetDnsName(host)) ?? host;
        const baseUrl = config.baseUrlExplicit ? config.baseUrl! : `http://${host}:${addr.port}`;
        config.baseUrl = baseUrl;
        writeServerInfo(config.dataDir, { baseUrl, host: config.host, port: addr.port });
        resolve({ server, baseUrl });
      })().catch(reject);
    });
    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") resolve(null);
      else reject(err);
    });
  });
}

const UI_CSS = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
         background: light-dark(#f7f7f9, #101014); color: light-dark(#1a1a1e, #e8e8ec); }
  a { color: light-dark(#0b62d6, #7ab8ff); text-decoration: none; }
  header.bar { display: flex; align-items: center; gap: 0.9rem; padding: 0.65rem 1.1rem;
               background: light-dark(#ffffff, #17171c); border-bottom: 1px solid light-dark(#e4e4ea, #26262e);
               position: sticky; top: 0; }
  header.bar h1 { font-size: 1rem; margin: 0; font-weight: 600; min-width: 0;
                  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .badge { font-size: 0.72rem; padding: 0.1rem 0.5rem; border-radius: 99px; text-transform: uppercase;
           letter-spacing: 0.04em; background: light-dark(#eceff4, #26262e); color: light-dark(#4a4a55, #a8a8b2); }
  .badge.live { background: light-dark(#e7f7ec, #16281c); color: light-dark(#1a7f37, #4ec97a); }
  .muted { color: light-dark(#777782, #8b8b96); font-size: 0.85rem; }
  .spacer { flex: 1; }
  .btn { font-size: 0.82rem; padding: 0.25rem 0.7rem; border-radius: 6px; border: 1px solid light-dark(#d8d8e0, #33333c);
         background: light-dark(#fff, #1d1d23); color: inherit; cursor: pointer; }
  main.gallery { max-width: 60rem; margin: 0 auto; padding: 1.4rem 1.1rem 4rem; }
  form.search input { width: 100%; padding: 0.55rem 0.9rem; border-radius: 8px; font: inherit;
                      font-size: 16px; /* <16px makes iOS zoom on focus */
                      border: 1px solid light-dark(#d8d8e0, #33333c); background: light-dark(#fff, #17171c); color: inherit; }
  .card { position: relative; display: flex; align-items: center; gap: 0.8rem; padding: 0.85rem 1rem;
          margin-top: 0.7rem; background: light-dark(#ffffff, #17171c);
          border: 1px solid light-dark(#e4e4ea, #26262e); border-radius: 10px; }
  .card:hover { border-color: light-dark(#0b62d6, #7ab8ff); }
  .card a.cover { position: absolute; inset: 0; z-index: 1; border-radius: 10px; }
  .card .title { font-weight: 600; color: light-dark(#0b62d6, #7ab8ff); }
  .card .desc { font-size: 0.85rem; color: light-dark(#666670, #9a9aa4); }
  .card .side { position: relative; z-index: 2; display: flex; align-items: center; gap: 0.8rem;
                margin-left: auto; flex-shrink: 0; }
  .card .prov { position: relative; z-index: 2; width: fit-content; }
  .tag { font-size: 0.78rem; color: light-dark(#0b62d6, #7ab8ff); }
  .branch { color: light-dark(#2da44e, #57d364); }
  details.menu { position: relative; }
  details.menu summary { list-style: none; cursor: pointer; padding: 0.1rem 0.6rem; border-radius: 6px;
                         border: 1px solid light-dark(#d8d8e0, #33333c); background: light-dark(#fff, #1d1d23);
                         font-size: 0.95rem; line-height: 1.4; }
  details.menu summary::-webkit-details-marker { display: none; }
  details.menu[open] summary { border-color: light-dark(#0b62d6, #7ab8ff); }
  .menu-items { position: absolute; right: 0; top: calc(100% + 4px); min-width: 7rem; z-index: 3;
                display: flex; flex-direction: column; overflow: hidden;
                background: light-dark(#ffffff, #1d1d23); border: 1px solid light-dark(#d8d8e0, #33333c);
                border-radius: 8px; box-shadow: 0 6px 20px rgba(0,0,0,0.12); }
  .menu-items a, .menu-items button { padding: 0.45rem 0.85rem; text-align: left; background: none;
                                      border: 0; font: inherit; color: inherit; cursor: pointer; }
  .menu-items a:hover, .menu-items button:hover { background: light-dark(#f2f2f6, #26262e); }
  .menu-items .danger { color: light-dark(#c93c3c, #ff7a7a); }
  h2.section { font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.06em;
               color: light-dark(#8a8a94, #77777f); margin: 1.6rem 0 0.2rem; }
  body.shell { display: flex; flex-direction: column; height: 100vh; height: 100dvh; }
  .shell header.bar { flex-wrap: nowrap; gap: 0.5rem; padding: 0.35rem 0.7rem; flex-shrink: 0; }
  .shell header.bar h1 { flex: 1; font-size: 0.9rem; }
  .shell header.bar > :not(h1) { flex-shrink: 0; }
  .revision-select { max-width: 10rem; font: inherit; font-size: 0.82rem; }
  .preview-info { min-width: 16rem; max-width: min(28rem, 90vw); padding: 0.7rem; font-size: 0.82rem; }
  .preview-info p { margin: 0.3rem 0; overflow-wrap: anywhere; }
  .route-bar { display: flex; align-items: center; gap: 0.5rem; margin: 0; padding: 0.3rem 0.7rem;
               border-bottom: 1px solid light-dark(#e4e4ea, #26262e); flex-shrink: 0; }
  .route-bar input { flex: 1; min-width: 0; font: 16px ui-monospace, SFMono-Regular, Menlo, monospace;
                     padding: 0.2rem 0.45rem; border: 1px solid light-dark(#d8d8e0, #33333c);
                     border-radius: 5px; background: light-dark(#fff, #17171c); color: inherit; }
  iframe.preview { display: block; width: 100%; flex: 1; min-height: 0; border: 0;
                   background: light-dark(#fff, #16161a); }
  .subbar { display: flex; flex-wrap: wrap; gap: 0.6rem; padding: 0.4rem 1.1rem; font-size: 0.82rem;
            color: light-dark(#777782, #8b8b96); background: light-dark(#ffffff, #17171c);
            border-bottom: 1px solid light-dark(#e4e4ea, #26262e); }
  code { background: light-dark(#f0f0f3, #26262e); padding: 0.05em 0.35em; border-radius: 4px;
         font: 0.92em ui-monospace, SFMono-Regular, Menlo, monospace; }
  .prov { font-size: 0.78rem; color: light-dark(#8a8a94, #77777f); }
  .empty { text-align: center; padding: 4rem 0; }
  @media (max-width: 640px) {
    header.bar { flex-wrap: wrap; gap: 0.55rem; padding: 0.55rem 0.8rem; }
    .subbar { padding: 0.4rem 0.8rem; }
    main.gallery { padding: 1rem 0.8rem 4rem; }
    .card { flex-wrap: wrap; padding: 0.75rem 0.85rem; }
    .card .side { margin-left: 0; width: 100%; justify-content: flex-start;
                  flex-wrap: wrap; flex-shrink: 1; row-gap: 0.3rem; }
    .shell .revision-select { max-width: 8rem; }
    .shell .live { display: none; }
    .shell header.bar { gap: 0.35rem; }
    .shell header.bar .btn { padding: 0.25rem 0.45rem; }
  }
  @media (pointer: coarse) {
    details.menu summary { padding: 0.35rem 0.85rem; }
    .menu-items a, .menu-items button { padding: 0.7rem 1rem; }
    .btn { padding: 0.45rem 0.9rem; }
  }
`;

function page(title: string, body: string, bodyAttrs = ""): string {
  return htmlDoc(title, UI_CSS, body, bodyAttrs);
}

function tildify(p: string): string {
  const home = os.homedir();
  return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

/** git@github.com:user/repo.git and https URLs both display as github.com/user/repo */
function shortRemote(url: string): string {
  return url
    .replace(/^\w+:\/\//, "")
    .replace(/^git@/, "")
    .replace(":", "/")
    .replace(/\.git$/, "");
}

// fish-prompt style: ~/code/serve-mcp/ (main) · github.com/user/repo
function provenanceBits(context: SourceContext | undefined): string[] {
  if (!context) return [];
  const bits: string[] = [];
  const raw = context.path ?? context.cwd;
  const branch = context.git?.branch
    ? ` <span class="branch">(${escapeHtml(context.git.branch)})</span>`
    : "";
  if (raw) {
    const isFile = /\.[^/.]+$/.test(path.basename(raw));
    const dir = tildify(isFile ? path.dirname(raw) : raw).replace(/\/?$/, "/");
    bits.push(`<code>${escapeHtml(dir)}</code>${branch}`);
  } else if (branch) {
    bits.push(branch.trim());
  }
  if (context.git?.remote) {
    const short = shortRemote(context.git.remote);
    bits.push(`<a href="https://${escapeHtml(short)}" target="_blank" rel="noopener">${escapeHtml(short)}</a>`);
  }
  return bits;
}

function relTime(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// With topBase (/p/<slug>/f) links navigate the top window, so the address bar
// tracks the folder position and reload/share lands on the same place.
function listingHtml(
  rel: string,
  entries: { name: string; isDir: boolean; sizeBytes: number }[],
  topBase?: string
): string {
  const prefix = rel === "" || rel === "/" ? "" : rel.endsWith("/") ? rel : `${rel}/`;
  const link = (href: string, label: string) =>
    topBase !== undefined
      ? `<a target="_top" href="${escapeHtml(href)}">${label}</a>`
      : `<a href="${escapeHtml(href)}">${label}</a>`;
  const parent = prefix.replace(/[^/]+\/$/, "");
  const up =
    prefix === ""
      ? ""
      : `<li>${link(topBase !== undefined ? `${topBase}/${parent}` : "../", "../")}</li>`;
  const items = entries
    .map((e) => {
      const segment = encodeURIComponent(e.name) + (e.isDir ? "/" : "");
      const href = topBase !== undefined ? `${topBase}/${prefix}${segment}` : segment;
      const size = e.isDir ? "" : `<span class="size">${formatSize(e.sizeBytes)}</span>`;
      return `<li>${size}${link(href, `${escapeHtml(e.name)}${e.isDir ? "/" : ""}`)}</li>`;
    })
    .join("\n");
  return `<ul class="listing">${up}${items}</ul>`;
}

function galleryPage(pubs: Publication[], q?: string): string {
  const pinned = pubs.filter((p) => p.pinned);
  const rest = pubs.filter((p) => !p.pinned);
  const card = (p: Publication) => {
    const meta = [
      ...provenanceBits(p.context),
      p.tags.map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join(" "),
    ]
      .filter(Boolean)
      .join(" · ");
    return `
    <div class="card">
      <a class="cover" href="/p/${escapeHtml(p.slug)}" aria-label="Open ${escapeHtml(p.title)}"></a>
      <div style="min-width:0">
        <span class="title">${escapeHtml(p.title)}</span>
        ${p.description ? `<div class="desc">${escapeHtml(p.description)}</div>` : ""}
        ${meta ? `<div class="prov">${meta}</div>` : ""}
      </div>
      <div class="side">
        ${p.live ? `<span class="badge live" title="serves from the source path — edits show">live</span>` : ""}
        <span class="badge">${escapeHtml(p.kind ?? "")}</span>
        <span class="muted">${p.revisions.length} rev · ${relTime(p.updatedAt)}</span>
        <details class="menu">
          <summary aria-label="More actions">⋯</summary>
          <div class="menu-items">
            <a href="/raw/${escapeHtml(p.latestArtifactId)}">Raw</a>
            <button class="danger" data-del="${escapeHtml(p.slug)}">Delete</button>
          </div>
        </details>
      </div>
    </div>`;
  };
  const section = (label: string, items: Publication[]) =>
    items.length ? `<h2 class="section">${label}</h2>${items.map(card).join("\n")}` : "";
  const body = `
  <header class="bar"><h1>serve-mcp · artifact shelf</h1><div class="spacer"></div>
    <span class="muted">${pubs.length} publication${pubs.length === 1 ? "" : "s"}</span></header>
  <main class="gallery">
    <form class="search" method="get" action="/"><input name="q" placeholder="Search artifacts…" value="${escapeHtml(q ?? "")}"></form>
    ${pubs.length === 0 ? `<div class="empty muted">Nothing published yet. Agents publish with the <code>artifact_publish</code> MCP tool.</div>` : ""}
    ${pinned.length ? section("Pinned", pinned) + section("Recent", rest) : rest.map(card).join("\n")}
  </main>
  <script>
    document.addEventListener("click", (e) => {
      for (const d of document.querySelectorAll("details.menu[open]")) {
        if (!d.contains(e.target)) d.removeAttribute("open");
      }
      const b = e.target.closest("[data-del]");
      if (b && confirm('Delete "' + b.dataset.del + '" and all its revisions?')) {
        fetch("/api/publications/" + b.dataset.del, { method: "DELETE" })
          .then((r) => (r.ok ? location.reload() : alert("delete failed")));
      }
    });
  </script>`;
  return page("serve-mcp · artifact shelf", body);
}

function shellPage(
  pub: Publication,
  artifact: Artifact,
  sandbox: string,
  opts: { isRevision?: boolean; subpath?: string; search?: string } = {}
): string {
  const folder = artifact.kind === "static-folder";
  const publicationPath = `/p/${encodeURIComponent(pub.slug)}`;
  const revisionPath = (id: string) => `${publicationPath}/r/${encodeURIComponent(id)}`;
  const shellBase = opts.isRevision ? revisionPath(artifact.id) : publicationPath;
  const suffix = (opts.subpath !== undefined ? `/f/${opts.subpath}` : "") + (opts.search ?? "");
  const frameSrc = `/frame/${artifact.id}${folder ? `/${opts.subpath ?? ""}` : ""}${opts.search ?? ""}`;
  const revisionOptions = [
    `<option value="${escapeHtml(publicationPath + suffix)}"${!opts.isRevision ? " selected" : ""}>Latest · r${pub.revisions.length}</option>`,
    ...pub.revisions.map((id, i) =>
      `<option value="${escapeHtml(revisionPath(id) + suffix)}"${opts.isRevision && id === artifact.id ? " selected" : ""}>r${i + 1}</option>`
    ).reverse(),
  ].join("");
  const info = [
    `<p>${escapeHtml(artifact.kind)} · ${relTime(artifact.createdAt)}</p>`,
    pub.description ? `<p>${escapeHtml(pub.description)}</p>` : "",
    ...provenanceBits(artifact.context).map((bit) => `<p>${bit}</p>`),
    `<a href="/raw/${escapeHtml(artifact.id)}">Raw</a>`,
  ].join("");
  const body = `
  <header class="bar">
    <a href="/" title="back to shelf" aria-label="Back to shelf">←</a>
    <h1 title="${escapeHtml(pub.title)}">${escapeHtml(pub.title)}</h1>
    ${artifact.live ? `<span class="badge live" title="serves from the source path — edits show">live</span>` : ""}
    ${pub.revisions.length > 1 ? `<select id="revision" class="btn revision-select" aria-label="Revision">${revisionOptions}</select>` : ""}
    <button id="copy-url" class="btn">Copy URL</button>
    <details class="menu"><summary aria-label="Preview details" title="Preview details">⋯</summary>
      <div class="menu-items preview-info">${info}</div>
    </details>
  </header>
  ${folder ? `<form id="route" class="route-bar" data-base="${escapeHtml(shellBase)}">
    <label for="folder-path" class="muted">Path</label>
    <input id="folder-path" aria-label="Folder path" value="${escapeHtml(`/${decodeURI(opts.subpath ?? "")}${opts.search ?? ""}`)}" spellcheck="false" autocomplete="off">
    <button class="btn" type="submit">Go</button>
  </form>` : ""}
  <iframe class="preview" title="${escapeHtml(pub.title)}" sandbox="${sandbox}" src="${escapeHtml(frameSrc)}"></iframe>
  <script>
    const frame = document.querySelector('iframe.preview');
    const route = document.getElementById('route');
    const pathInput = document.getElementById('folder-path');
    if (location.hash) {
      frame.src += location.hash;
      if (pathInput) pathInput.value += location.hash;
    }
    document.getElementById('revision')?.addEventListener('change', (event) => {
      location.assign(event.target.value + location.hash);
    });
    route?.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = pathInput.value.trim();
      // Treat the input as a path within this publication, including ?query/#hash.
      const target = new URL(value.startsWith('/') ? value : '/' + value, location.origin);
      if (target.origin !== location.origin) return;
      location.assign(route.dataset.base + '/f' + target.pathname + target.search + target.hash);
    });
    document.getElementById('copy-url').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(location.href);
        else {
          const input = document.createElement('textarea');
          input.value = location.href;
          document.body.append(input);
          input.select();
          const copied = document.execCommand('copy');
          input.remove();
          if (!copied) throw new Error('copy failed');
        }
        button.textContent = 'Copied';
      } catch { button.textContent = 'Copy failed'; }
      setTimeout(() => button.textContent = 'Copy URL', 1200);
    });
  </script>`;
  return page(pub.title, body, 'class="shell"');
}
