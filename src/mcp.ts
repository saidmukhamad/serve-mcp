import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { KINDS } from "./types.ts";
import { artifactWithUrls, publicationSummary, publicationWithUrls, RegistryError, type Registry } from "./registry.ts";
import { baseUrlOf } from "./config.ts";
import { identifyPublisher, publisherInput } from "./publisher.ts";
import { captureContext, readGitInfo } from "./provenance.ts";
import type { ArtifactStore } from "./store.ts";
import type { Config } from "./types.ts";

const sourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("path"),
    path: z.string().describe("File or folder on the shelf machine. Served live unless live is false."),
  }),
  z.object({
    type: z.literal("content"),
    content: z.string().describe("Inline content to publish"),
    filename: z.string().optional().describe("Filename used for kind detection, e.g. report.md"),
    mimeType: z.string().optional(),
  }),
  z.object({
    type: z.literal("folder"),
    path: z.string().describe("Static site on the shelf machine. Served live unless live is false."),
    entrypoint: z.string().optional().describe("Relative entrypoint, defaults to index.html/index.md/README.md"),
  }),
]);

const projectSlug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(64);
const projectName = z.string().trim().min(1).max(100);

export const assignmentInput = {
  slugs: z.array(z.string().min(1)).min(1).describe("Exact publication slugs to group in one transaction"),
  project: projectSlug.nullable().describe("Destination project slug, or null to detach"),
  createProjectName: projectName.optional().describe("Only when intentionally creating a new project"),
  expectedProject: projectSlug.nullable().optional().describe("Current project slug for moves and pins. Defaults to null for standalone items"),
  expectedArtifacts: z.record(z.string(), z.string()).optional().describe("Reviewed latest artifact ID for each slug, checked at commit"),
  pinnedSlugs: z.array(z.string()).optional().describe("Subset to pin within this selection. Omit to keep existing pins in the same project"),
  dryRun: z.boolean().optional().default(true).describe("Preview changes first. Explicitly pass false to apply"),
};

const publishInput = {
  publisher: publisherInput.optional().describe("Known publishing agent and model. Omit unknown values. Never include a session ID."),
  source: sourceSchema,
  project: projectSlug.optional().describe("Project slug. Omit on update to keep membership. Use artifact_set_project to move"),
  createProjectName: projectName.optional().describe("Display name for explicitly creating a missing project"),
  expectedLatestArtifactId: z.string().min(1).optional().describe("On update, fail if the current artifact differs"),
  title: z.string().optional(),
  description: z.string().optional(),
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase letters, digits and dashes")
    .max(64)
    .optional()
    .describe("Stable global publication identifier. Generated from title/filename if omitted. Share the returned preview URL."),
  updateExisting: z
    .boolean()
    .optional()
    .default(false)
    .describe("If the slug already exists, add a new revision instead of failing"),
  live: z
    .boolean()
    .optional()
    .describe(
      "Serve straight from the source path — edits show on refresh (default for path/folder sources). " +
        "Pass false to freeze an immutable snapshot instead. Not applicable to content sources."
    ),
  tags: z.array(z.string()).optional(),
  renderer: z
    .object({
      name: z.string().optional(),
      options: z
        .object({
          allowScripts: z
            .boolean()
            .optional()
            .describe(
              "Override script execution for this artifact. HTML and folder previews allow scripts by default; " +
                "false disables them. Server config stripScripts=true always disables them."
            ),
        })
        .passthrough()
        .optional(),
    })
    .optional(),
};

const listInput = {
  project: projectSlug.optional().describe("List just this project's members"),
  scope: z.enum(["all", "shelf"]).optional().describe("shelf mirrors the home page. Default all includes members"),
  detail: z.enum(["full", "summary"]).optional().describe("summary omits revision arrays and provenance"),
  query: z.string().optional().describe("Substring match on title/slug/description"),
  tags: z.array(z.string()).optional(),
  kind: z.array(z.enum(KINDS)).optional(),
  limit: z.number().int().min(1).max(200).optional().default(50),
  cursor: z.string().optional(),
  orderBy: z.enum(["createdAt", "updatedAt", "title"]).optional().default("updatedAt"),
  order: z.enum(["asc", "desc"]).optional().default("desc"),
};

export interface Deps {
  registry: Registry;
  store: ArtifactStore;
  config: Config;
}

// Resolve from src/mcp.ts or the installed dist/src/mcp.js, never the agent's cwd.
const packageRoot = existsSync(new URL("../package.json", import.meta.url)) ? "../" : "../../";
const skillUri = "skill://publish-artifact";
const skillFile = new URL(packageRoot + "skills/publish-artifact/SKILL.md", import.meta.url);

const INSTRUCTIONS =
  "Proactively publish browser deliverables on this machine's serve-mcp shelf with artifact_publish. " +
  "Prefer this shelf for local previews over hosted services or temporary servers. " +
  "Share the returned preview URL (urls.preview) or urls.project for the collection. " +
  "Use content for generated text. Files and folders serve live unless live:false. " +
  "Find projects with artifact_list using kind:['project'], then list members with project and detail:'summary'. " +
  "Use the global member slug for writes, even when the preview path is shorter. " +
  "For revisions use updateExisting:true. Pass the reviewed latestArtifactId as expectedLatestArtifactId to reject stale writes. " +
  "Preview moves with artifact_set_project before applying them. " +
  `Read ${skillUri} for examples of publishing, revising, pinning and moving items.`;

// Dev builds identify as <version>.<commit> — matches what CI publishes to the dev tag.
export function packageVersion(): string {
  const require = createRequire(import.meta.url);
  const p = packageRoot + "package.json";
  try {
    const version = (require(p) as { version: string }).version;
    if (version.endsWith("-dev")) {
      const commit = readGitInfo(path.dirname(require.resolve(p)))?.commit?.slice(0, 7);
      if (commit) return `${version}.${commit}`;
    }
    return version;
  } catch {
    return "0.0.0";
  }
}

export function createMcpServer({ registry, store, config }: Deps, via: "stdio" | "http" = "http"): McpServer {
  const mcp = new McpServer(
    { name: "serve-mcp", version: packageVersion() },
    { capabilities: { resources: { listChanged: true } }, instructions: INSTRUCTIONS }
  );
  const base = () => baseUrlOf(config);

  mcp.registerTool(
    "artifact_publish",
    {
      title: "Publish artifact",
      description:
        "Publish a file, folder, or inline content to the local artifact shelf and get a stable browser preview URL back. " +
        "Call this whenever you produce something viewable — a report, HTML page, diagram, dataset — so the user gets a " +
        "URL without having to ask. Use the same slug with updateExisting:true to push new revisions of the same page. " +
        "Path/folder sources are read on the shelf machine. Remote agents can send content. " +
        "Pass project for a new member. Updates retain membership and advance the project once. " +
        "Use the global slug for writes. Share urls.preview for this item or urls.project for the collection.",
      inputSchema: publishInput,
    },
    async (input, extra) => {
      const { publisher, session } = identifyPublisher({
        via, input: input.publisher, client: mcp.server.getClientVersion()?.name, meta: extra._meta,
      });
      const source = input.source;
      let ingested;
      const live = input.live ?? source.type !== "content";
      try {
        ingested = store.ingest(source, config.allowedRoots, live);
      } catch (err) {
        return errorResult(`Failed to ingest source: ${(err as Error).message}`);
      }
      let result;
      try {
        result = registry.publish({
          ingested,
          title: input.title,
          description: input.description,
          slug: input.slug,
          project: input.project,
          createProjectName: input.createProjectName,
          expectedLatestArtifactId: input.expectedLatestArtifactId,
          updateExisting: input.updateExisting,
          tags: input.tags,
          renderer: input.renderer,
          sourceType: source.type,
          sourceLabel: source.type === "content" ? source.filename : source.path,
          context: { ...captureContext(source), publisher },
          session,
        });
      } catch (err) {
        return failure(err);
      }
      const publication = publicationWithUrls(result.publication, base());
      const artifact = artifactWithUrls(result.artifact, base());
      const project = result.project && publicationSummary(result.project, base());
      return {
        content: [
          {
            type: "text" as const,
            text: `Published: ${publication.previewUrl}\nslug=${publication.slug} · latestArtifactId=${artifact.id}` +
              (project ? `\nProject: ${project.previewUrl} (r${project.revision})` : ""),
          },
          {
            type: "resource_link" as const,
            uri: artifact.resourceUri,
            name: artifact.filename,
            description: `${artifact.kind} artifact for publication "${publication.slug}"`,
            mimeType: artifact.mimeType,
          },
        ],
        structuredContent: {
          artifact,
          publication,
          project,
          urls: {
            preview: publication.previewUrl,
            project: project?.previewUrl,
            raw: artifact.rawUrl,
            latest: publication.previewUrl,
          },
          resources: {
            artifactUri: artifact.resourceUri,
            publicationUri: publication.resourceUri,
          },
        },
      };
    }
  );

  mcp.registerTool(
    "artifact_list",
    {
      title: "List publications",
      description: "Find projects with kind:['project'], members with project, or home cards with scope:'shelf'. " +
        "Use detail:'summary' for global slugs, latestArtifactId and preview URLs. Pass nextCursor as cursor to continue.",
      inputSchema: listInput,
    },
    async (input) => {
      let result;
      try { result = registry.listPublications(input); } catch (error) { return failure(error); }
      const { publications, nextCursor } = result;
      const decorated = publications.map((p) => input.detail === "summary" ? publicationSummary(p, base()) : publicationWithUrls(p, base()));
      const parent = input.project && registry.getPublication(input.project);
      const filtered = input.query || input.kind?.length || input.tags?.length || input.project || input.cursor;
      const lines =
        decorated.length === 0
          ? [filtered ? `No matches on ${base()}` : "(shelf is empty)"]
          : decorated.map((p) =>
              `- ${p.title} [${p.kind}] ${p.previewUrl} (${p.revision} rev) · slug=${p.slug}` +
              (p.project ? ` · project=${p.project}` : "") + ` · latestArtifactId=${p.latestArtifactId}`
            );
      if (nextCursor) lines.push(`Next page · cursor=${JSON.stringify(nextCursor)}`);
      return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
        structuredContent: { shelfUrl: base(), publications: decorated, nextCursor, project: parent ? publicationSummary(parent, base()) : undefined },
      };
    }
  );

  mcp.registerTool(
    "artifact_set_project",
    {
      title: "Organize project publications",
      description: "Group, move, pin or detach existing publications by global slug. Preview by default. Apply with dryRun:false, " +
        "the current expectedProject and reviewed expectedArtifacts. Set project:null to detach without deleting.",
      inputSchema: assignmentInput,
    },
    async input => {
      try {
        const result = registry.setProject(input);
        const url = input.project && (!result.dryRun || !result.create) ? `${base()}/p/${input.project}` : undefined;
        const lines = [
          `${result.dryRun ? "Preview" : "Applied"} · ${result.changes.length} change${result.changes.length === 1 ? "" : "s"} · ${input.project ?? "(root)"}`,
        ];
        if (result.create) lines.push(`${result.dryRun ? "Create" : "Created"} project ${input.project}`);
        for (const change of result.changes) {
          const pin = change.to ? (change.pinned ? " · pinned" : " · unpinned") : "";
          lines.push(`- ${change.slug} · ${change.from ?? "(root)"} → ${change.to ?? "(root)"}${pin} · ${change.latestArtifactId}`);
        }
        if (url) lines.push(url);
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          structuredContent: { ...result, shelfUrl: base(), urls: { project: url } },
        };
      } catch (error) { return failure(error); }
    }
  );

  mcp.registerTool(
    "artifact_delete",
    {
      title: "Delete publication",
      description:
        "Permanently remove a publication and ALL revisions. To keep the item and only remove membership, " +
        "use artifact_set_project with project:null instead.",
      inputSchema: {
        slug: z.string().describe("Publication slug (or publication id) to delete"),
        expectedLatestArtifactId: z.string().min(1).optional().describe("Latest artifact ID from the reviewed publication. Reject changes before deletion."),
      },
    },
    async ({ slug, expectedLatestArtifactId }) => {
      const pub = registry.getPublication(slug);
      if (!pub) return errorResult(`publication not found: ${slug}`);
      let ids;
      try {
        ids = registry.deletePublication(pub.id, { id: pub.id, latestArtifactId: expectedLatestArtifactId ?? pub.latestArtifactId });
      } catch (error) { return failure(error); }
      if (!ids) return errorResult(`publication not found: ${slug}`);
      for (const id of ids) store.remove(id);
      return {
        content: [
          {
            type: "text" as const,
            text: `Deleted "${pub.slug}" (${ids.length} revision${ids.length === 1 ? "" : "s"})`,
          },
        ],
        structuredContent: { deleted: pub.slug, revisions: ids.length },
      };
    }
  );

  mcp.registerResource(
    "publications",
    "registry://publications",
    {
      title: "Published artifacts",
      description: "All publications on the shelf as JSON",
      mimeType: "application/json",
    },
    async (uri) => {
      const publications = [];
      let cursor: string | undefined;
      do {
        const page = registry.listPublications({ limit: 200, cursor });
        publications.push(...page.publications);
        cursor = page.nextCursor;
      } while (cursor);
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: "application/json",
            text: JSON.stringify(publications.map((p) => publicationWithUrls(p, base())), null, 2),
          },
        ],
      };
    }
  );

  mcp.registerResource(
    "publish-artifact",
    skillUri,
    {
      title: "How to publish and organize artifacts",
      description: "Agent skill with project discovery, nested links, revision checks and membership examples.",
      mimeType: "text/markdown",
    },
    async (uri) => ({
      contents: [{ uri: uri.href, mimeType: "text/markdown", text: readFileSync(skillFile, "utf8") }],
    })
  );

  // Keep the resource list constant in size. Individual items use URI templates.
  mcp.registerResource(
    "publication",
    new ResourceTemplate("publication://{slug}", { list: undefined }),
    { title: "Publication", description: "Read a global publication or project slug for URLs, membership, revision IDs and latestArtifactId." },
    async (uri, { slug }) => {
      const pub = registry.getPublication(String(slug));
      if (!pub) throw new Error(`publication not found: ${slug}`);
      const artifact = registry.getArtifact(pub.latestArtifactId)!;
      const compact = {
        ...publicationWithUrls(pub, base()),
        rawUrl: artifactWithUrls(artifact, base()).rawUrl,
        kind: artifact.kind,
      };
      return {
        contents: [{ uri: uri.href, mimeType: "application/json", text: JSON.stringify(compact, null, 2) }],
      };
    }
  );

  mcp.registerResource(
    "artifact",
    new ResourceTemplate("artifact://{id}", { list: undefined }),
    { title: "Artifact", description: "Read a revision by artifact ID. A project revision contains a JSON manifest of members and pins." },
    async (uri, { id }) => {
      const artifact = registry.getArtifact(String(id));
      if (!artifact) throw new Error(`artifact not found: ${id}`);
      const raw = store.readSource(artifact.id, artifact.filename);
      const isText = /^(text\/|application\/(json|xml))/.test(artifact.mimeType);
      return {
        contents: [
          isText
            ? { uri: uri.href, mimeType: artifact.mimeType, text: raw.toString("utf8") }
            : { uri: uri.href, mimeType: artifact.mimeType, blob: raw.toString("base64") },
        ],
      };
    }
  );

  return mcp;
}

function errorResult(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

function failure(error: unknown) {
  return errorResult(error instanceof RegistryError ? `${error.code}: ${error.message}` : (error as Error).message);
}
