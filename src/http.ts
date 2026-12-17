import { Hono, type Context } from "hono";
import { serve, type ServerType } from "@hono/node-server";
import fs from "node:fs";
import path from "node:path";
import { detectMime, FOLDER_INDEXES } from "./kinds.ts";
import { sendFile } from "./send-file.ts";
import { advertiseHost, baseUrlOf } from "./config.ts";
import { isCgnat, resolveTailnetDnsName } from "./tailnet.ts";
import { writeServerInfo } from "./server-info.ts";
import { artifactWithUrls, publicationWithUrls } from "./registry.ts";
import type { Artifact } from "./types.ts";
import {
  renderArtifact,
  renderMarkdown,
  renderCsv,
  renderJson,
  cspFor,
  allowsScripts,
  sandboxFor,
  escapeHtml,
  docShell,
  hasMermaid,
  mermaidCsp,
  FRAME_CSP,
} from "./render.ts";
import { galleryPage, shellPage, listingHtml } from "./ui.ts";
import { FRAME_NAVIGATION_JS, withNavigationBridge } from "./navigation.ts";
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

  // All preview URLs share revision validation and folder-path handling.
  app.on("GET", ["/p/:slug", "/p/:slug/f/*", "/p/:slug/r/:artifactId", "/p/:slug/r/:artifactId/f/*"], (c) => {
    const pub = registry.getPublication(c.req.param("slug"));
    if (!pub) return c.text("publication not found", 404);
    const revisionId = c.req.param("artifactId");
    const artifact = registry.getArtifact(revisionId ?? pub.latestArtifactId);
    if (!artifact || artifact.publicationId !== pub.id) return c.text("revision not found", 404);
    const url = new URL(c.req.url);
    const segments = url.pathname.split("/");
    const folderIndex = revisionId ? 5 : 3;
    const subpath = segments[folderIndex] === "f" ? segments.slice(folderIndex + 1).join("/") : undefined;
    if (subpath !== undefined) {
      if (artifact.kind !== "static-folder") return c.redirect(`/p/${pub.slug}${revisionId ? `/r/${revisionId}` : ""}`);
      let rel: string;
      try { rel = decodeURIComponent(subpath); }
      catch { return c.text("invalid path", 400); }
      const entry = store.statFolderPath(artifact.id, rel || ".");
      if (!entry) return c.text("not found", 404);
      if (entry.type === "dir" && subpath && !subpath.endsWith("/")) return c.redirect(`${url.pathname}/${url.search}`);
    }
    c.header("Content-Security-Policy", SHELL_CSP);
    return c.html(shellPage(pub, artifact, shellSandbox(artifact), { subpath, isRevision: !!revisionId, search: url.search }));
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
          return serveFolderFile(c, candidate, artifact);
        }
      }
      const owner = registry.getPublication(artifact.publicationId);
      const { body, contentType } = docShell(
        artifact.title,
        listingHtml(rel, store.listFolder(artifact.id, rel === "" ? "." : rel), !allowsScripts(artifact, config) && owner ? `/p/${owner.slug}/f` : undefined)
      );
      return send(c, allowsScripts(artifact, config) ? withNavigationBridge(body) : body, contentType);
    }
    return serveFolderFile(c, entry.abs, artifact);
  });

  async function serveFolderFile(c: Context, abs: string, artifact: Artifact) {
    const name = path.basename(abs);
    const bridge = (html: string) => allowsScripts(artifact, config) ? withNavigationBridge(html) : html;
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
      return send(c, bridge(withRawLink), rendered.contentType);
    }
    if (wantsRaw) c.header("Content-Disposition", `attachment; filename="${name.replace(/[^\w.\-]/g, "_")}"`);
    if (!wantsRaw && /\.html?$/i.test(name)) return send(c, bridge(fs.readFileSync(abs, "utf8")), "text/html; charset=utf-8");
    return sendFile(c, abs, detectMime(name));
  }

  app.get("/raw/:artifactId", (c) => {
    const artifact = registry.getArtifact(c.req.param("artifactId"));
    if (!artifact) return c.text("artifact not found", 404);
    if (artifact.kind === "static-folder" && artifact.filename === "files") {
      return c.redirect(`/frame/${artifact.id}/`);
    }
    c.header("Content-Security-Policy", FRAME_CSP);
    const mime = artifact.mimeType === "text/html" ? "text/plain; charset=utf-8" : artifact.mimeType;
    return sendFile(c, store.sourcePath(artifact.id, artifact.filename), mime);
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

  app.get("/vendor/navigation.js", (c) => send(c, FRAME_NAVIGATION_JS, "text/javascript; charset=utf-8"));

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
