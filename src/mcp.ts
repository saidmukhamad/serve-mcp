import { createRequire } from "node:module";
import path from "node:path";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { KINDS } from "./types.ts";
import { artifactWithUrls, publicationSummary, publicationWithUrls, RegistryError, type Registry } from "./registry.ts";
import { baseUrlOf } from "./config.ts";
import { captureContext, readGitInfo } from "./provenance.ts";
import type { ArtifactStore } from "./store.ts";
import type { Config } from "./types.ts";

const sourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("path"),
    path: z.string().describe("Path to a file (or folder) to snapshot and publish"),
  }),
  z.object({
    type: z.literal("content"),
    content: z.string().describe("Inline content to publish"),
    filename: z.string().optional().describe("Filename used for kind detection, e.g. report.md"),
    mimeType: z.string().optional(),
  }),
  z.object({
    type: z.literal("folder"),
    path: z.string().describe("Path to a folder to snapshot as a static site"),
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

const INSTRUCTIONS =
  "When you generate anything the user would view in a browser — a report, HTML page, chart, diagram, " +
  "dashboard, dataset, or folder — proactively call artifact_publish and give the user the preview URL, " +
  "without being asked. serve-mcp is this machine's local artifact shelf; prefer it over hosted pages, " +
  "cloud artifacts, or spinning up ad-hoc HTTP servers. " +
  "path/folder sources serve live from disk by default (edits show on refresh); pass live:false to freeze " +
  "an immutable snapshot. Use content sources for generated text. " +
  "Republish with the same slug and updateExisting:true to update a page at a stable URL. " +
  "Use artifact_list with kind:['project'] to discover projects and project:<slug> to find members. " +
  "Pass project on new publications. Updates keep membership and advance the project automatically. " +
  "Share urls.preview as returned. A member's URL is nested under the project and may differ from its global slug. " +
  "Use artifact_set_project to organize existing items. Preview first, then apply the reviewed selection.";

// Dev builds identify as <version>.<commit> — matches what CI publishes to the dev tag.
export function packageVersion(): string {
  const require = createRequire(import.meta.url);
  for (const p of ["../package.json", "../../package.json"]) {
    try {
      const version = (require(p) as { version: string }).version;
      if (version.endsWith("-dev")) {
        const commit = readGitInfo(path.dirname(require.resolve(p)))?.commit?.slice(0, 7);
        if (commit) return `${version}.${commit}`;
      }
      return version;
    } catch {}
  }
  return "0.0.0";
}

export function createMcpServer({ registry, store, config }: Deps): McpServer {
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
        "For a collection, pass the project slug. Return urls.preview for this item or urls.project for the collection.",
      inputSchema: publishInput,
    },
    async (input) => {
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
          context: captureContext(source),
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
      description: "Find publications and projects. Use kind: ['project'] to discover collections, then project: '<slug>' to list members. Use detail: 'summary' for compact results.",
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
      description: "Add, move, detach or pin existing publications by exact slug. Preview by default. Apply with dryRun:false and the reviewed expectedProject. Each changed project gets one revision.",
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
        "Remove a publication and ALL of its revisions from the shelf, including stored files. Irreversible.",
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

  // Not enumerated in resources/list — one registry:// entry beats N noisy
  // per-publication entries in host UIs; direct reads still resolve.
  mcp.registerResource(
    "publication",
    new ResourceTemplate("publication://{slug}", { list: undefined }),
    { title: "Publication", description: "Compact JSON for one publication (URLs, latest revision)" },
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
    { title: "Artifact", description: "Raw source of an artifact revision" },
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
