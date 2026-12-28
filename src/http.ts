import { Hono, type Context } from "hono";
import { serve, type ServerType } from "@hono/node-server";
import fs from "node:fs";
import path from "node:path";
import { detectMime, FOLDER_INDEXES } from "./kinds.ts";
import { sendFile } from "./send-file.ts";
import { advertiseHost, baseUrlOf } from "./config.ts";
import { isCgnat, resolveTailnetDnsName } from "./tailnet.ts";
import { writeServerInfo } from "./server-info.ts";
import { artifactWithUrls, publicationPath, publicationSummary, publicationWithUrls, RegistryError } from "./registry.ts";
import { KINDS, type Artifact } from "./types.ts";
import { z } from "zod";
import { resumeCommand } from "./session.ts";
import { projectPage } from "./project-ui.ts";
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
import { assignmentInput, createMcpServer, packageVersion, type Deps } from "./mcp.ts";

export type { Deps };

const SHELL_CSP =
  "default-src 'self'; img-src 'self' data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-src 'self'; connect-src 'self'";

const assignment = z.object(assignmentInput).strict();
const listQuery = z.object({
  q: z.string().optional(), project: z.string().min(1).optional(),
  scope: z.enum(["shelf","all"]).optional(), kind: z.enum(KINDS).optional(),
  detail: z.enum(["summary","full"]).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50), cursor: z.string().optional(),
});

function send(c: Context, body: string | Buffer, contentType: string) {
  c.header("Content-Type", contentType);
  return typeof body === "string" ? c.body(body) : c.body(body as Uint8Array<ArrayBuffer>);
}

export function createApp({ registry, store, config }: Deps): Hono {
  const app = new Hono();
  const base = () => baseUrlOf(config);
  app.onError((error, c) => {
    if (error instanceof RegistryError) {
      const status = error.code.endsWith("NOT_FOUND") ? 404
        : error.code === "STALE_REVISION" && c.req.method === "DELETE" ? 412
        : error.code.startsWith("INVALID") ? 400 : 409;
      return c.json({ error: error.message, code: error.code }, status);
    }
    console.error(error);
    return c.text("Internal server error", 500);
  });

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
    const q = c.req.query("q")?.trim() || undefined;
    const { publications, nextCursor } = registry.listPublications({
      query: q, scope: q ? "all" : "shelf", limit: 200, cursor: c.req.query("cursor")
    });
    c.header("Content-Security-Policy", SHELL_CSP);
    return c.html(galleryPage(publications, q, nextCursor));
  });

  // /p/<slug>[/<member>][/r/<artifact>][/f/<path>]. Parse only the route
  // prefix so the folder's escaped path (including any r/ or f/) stays intact.
  app.on("GET", ["/p/:slug", "/p/:slug/*"], (c) => {
    const url = new URL(c.req.url);
    const slug = c.req.param("slug");
    const tail = url.pathname.split("/").slice(3);
    const member = tail[0] && tail[0] !== "r" && tail[0] !== "f" ? tail.shift() : undefined;
    const pub = member ? registry.resolveMember(slug, member) : registry.getPublication(slug);
    if (!pub) return c.text("publication not found", 404);
    let revisionId: string | undefined;
    if (tail[0] === "r") {
      tail.shift();
      revisionId = tail.shift();
      if (!revisionId) return c.text("revision not found", 404);
    }
    const artifact = registry.getArtifact(revisionId ?? pub.latestArtifactId);
    if (!artifact || artifact.publicationId !== pub.id) return c.text("revision not found", 404);
    const root = publicationPath(pub) + (revisionId ? "/r/" + encodeURIComponent(revisionId) : "");
    if (tail.length && tail[0] !== "f" && !(tail.length === 1 && tail[0] === "")) {
      return c.text("not found", 404);
    }
    let subpath = tail[0] === "f" && artifact.kind === "static-folder" ? tail.slice(1).join("/") : undefined;
    if (subpath !== undefined) {
      let rel: string;
      try { rel = decodeURIComponent(subpath); }
      catch { return c.text("invalid path", 400); }
      const entry = store.statFolderPath(artifact.id, rel || ".");
      if (!entry) return c.text("not found", 404);
      if (entry.type === "dir" && subpath && !subpath.endsWith("/")) subpath += "/";
    }
    const canonical = root + (subpath !== undefined && (subpath || !pub.project) ? "/f/" + subpath : "");
    if (url.pathname !== canonical) {
      // Members can move again. Don't permanently cache their current owner.
      c.header("Cache-Control", "no-store");
      return c.redirect(canonical + url.search, 302);
    }
    c.header("Content-Security-Policy", SHELL_CSP);
    if (artifact.kind === "project") return c.html(projectPage(pub, artifact, registry.projectView(artifact), !!revisionId));
    const session = config.showSessionIds && artifact.context.publisher?.resumable
      ? registry.getSession(artifact.id) : undefined;
    if (session) c.header("Cache-Control", "no-store");
    return c.html(shellPage(pub, artifact, shellSandbox(artifact), {
      subpath, isRevision: !!revisionId, search: url.search,
      session: session && { id: session.id, command: resumeCommand(session) },
    }));
  });

  app.get("/frame/:artifactId", async (c) => {
    const artifact = registry.getArtifact(c.req.param("artifactId"));
    if (!artifact) return c.text("artifact not found", 404);
    if (artifact.kind === "static-folder") return c.redirect(`/frame/${artifact.id}/`);
    if (artifact.kind === "project") {
      const pub = registry.getPublication(artifact.publicationId);
      return pub ? c.redirect(`/p/${pub.slug}/r/${artifact.id}`) : c.text("publication not found", 404);
    }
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
      const scripts = allowsScripts(artifact, config);
      const owner = scripts ? null : registry.getPublication(artifact.publicationId);
      // Without the navigation bridge, directory links open the top-level
      // preview. Keep them on the exact artifact that supplied the listing.
      const topBase = owner ? `${publicationPath(owner)}/r/${artifact.id}/f` : undefined;
      const { body, contentType } = docShell(
        artifact.title,
        listingHtml(rel, store.listFolder(artifact.id, rel === "" ? "." : rel), topBase)
      );
      return send(c, scripts ? withNavigationBridge(body) : body, contentType);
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
    const parsed = listQuery.safeParse(c.req.query());
    if (!parsed.success) return c.json({ error: "Invalid list options" }, 400);
    const { q, scope, project, kind, detail, limit, cursor } = parsed.data;
    const { publications, nextCursor } = registry.listPublications({
      query: q, scope, project, kind: kind ? [kind] : undefined, limit, cursor,
      tags: c.req.queries("tag"),
    });
    return c.json({
      publications: publications.map((p) => detail === "summary" ? publicationSummary(p, base()) : publicationWithUrls(p, base())),
      nextCursor,
      shelfUrl: base(),
    });
  });

  app.put("/api/publications/:slug/project", async c => {
    if (c.req.header("content-type")?.split(";")[0].trim() !== "application/json") {
      return c.json({ error: "Use application/json" }, 415);
    }
    const params = await c.req.json().catch(() => null);
    if (!params || typeof params !== "object" || Array.isArray(params)) return c.json({ error: "Invalid request" }, 400);
    const parsed = assignment.safeParse({ dryRun: false, ...params, slugs: [c.req.param("slug")] });
    if (!parsed.success) return c.json({ error: "Check the project name and selection" }, 400);
    return c.json(registry.setProject(parsed.data));
  });

  app.delete("/api/publications/:slug", (c) => {
    const slug = c.req.param("slug");
    const condition = c.req.header("If-Match");
    if (!condition) {
      if (!registry.getPublication(slug)) return c.json({ error: "publication not found" }, 404);
      return c.json({ error: 'Refresh before deleting. Supply If-Match: "<id>:<latestArtifactId>".' }, 428);
    }
    const match = /^"([\w-]+):([\w-]+)"$/.exec(condition);
    if (!match) return c.json({ error: "Expected a single publication and revision in If-Match" }, 400);
    const ids = registry.deletePublication(slug, { id: match[1], latestArtifactId: match[2] });
    if (!ids) return c.json({ error: "publication not found" }, 404);
    for (const id of ids) store.remove(id);
    return c.json({ deleted: c.req.param("slug"), revisions: ids.length });
  });

  app.get("/vendor/mermaid.js", (c) => {
    c.header("Cache-Control", "public, max-age=86400");
    return send(c, fs.readFileSync(MERMAID_JS), "text/javascript; charset=utf-8");
  });

  app.get("/vendor/navigation.js", (c) => send(c, FRAME_NAVIGATION_JS, "text/javascript; charset=utf-8"));

  app.get("/healthz", (c) => c.json({ ok: true, name: "serve-mcp", version: packageVersion(), features: ["projects"] }));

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
