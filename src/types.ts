export const KINDS = [
  "markdown",
  "mdx",
  "html",
  "image",
  "svg",
  "json",
  "csv",
  "text",
  "static-folder",
  "project",
  "binary",
] as const;

export type ArtifactKind = (typeof KINDS)[number];

export type Source =
  | { type: "path"; path: string }
  | { type: "content"; content: string; filename?: string; mimeType?: string }
  | { type: "folder"; path: string; entrypoint?: string };

export interface RendererRef {
  name?: string;
  options?: { allowScripts?: boolean; [key: string]: unknown };
}

export interface GitInfo {
  branch?: string;
  remote?: string;
  commit?: string;
}

export interface Publisher {
  agent: "codex" | "claude" | "agy";
  model?: string;
  via: "cli" | "stdio" | "http";
  source: "input" | "env" | "metadata" | "client" | "hook";
  resumable?: boolean;
}

/** Kept out of SourceContext and API results. Preview display is opt-in. */
export interface Session {
  agent: Publisher["agent"];
  id: string;
  cwd: string;
}

/** Where a publish came from: the source path or publisher cwd, plus git provenance. */
export interface SourceContext {
  path?: string;
  cwd?: string;
  git?: GitInfo;
  publisher?: Publisher;
}

export interface Ingested {
  id: string;
  kind: ArtifactKind;
  mimeType: string;
  sha256: string;
  filename: string;
  sizeBytes: number;
  /** true = served from the source path (symlinked, edits show); false = snapshot. */
  live: boolean;
}

export interface Artifact extends Ingested {
  publicationId: string;
  title: string;
  source: { type: Source["type"]; label?: string };
  context: SourceContext;
  renderer: RendererRef;
  createdAt: string;
}

export interface Publication {
  id: string;
  slug: string;
  title: string;
  description?: string;
  latestArtifactId: string;
  revisions: string[];
  tags: string[];
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  /** Current project slug. Membership belongs to a publication, not an individual file. */
  project?: string;
  /** URL segment inside this project. The publication slug remains global. */
  projectSegment?: string;
  projectPinned?: boolean;
  memberCount?: number;
  liveCount?: number;
  lastChange?: string;
  revision: number;
  kind?: ArtifactKind;
  /** Context of the latest revision, when loaded via listPublications. */
  context?: SourceContext;
  /** Whether the latest revision serves live from its source path. */
  live?: boolean;
}

export interface ProjectMember {
  publicationId: string;
  slug: string;
  title: string;
  description?: string;
  artifactId: string;
  revision: number;
  updatedAt: string;
  kind: ArtifactKind;
  filename: string;
  live: boolean;
  pinned: boolean;
}

export interface ProjectManifest {
  version: 1;
  slug: string;
  change: string;
  members: ProjectMember[];
}

export interface Config {
  host: string;
  /** null = ephemeral: the OS assigns a free port at bind time. */
  port: number | null;
  dataDir: string;
  /** null until a server binds or an existing one is discovered. */
  baseUrl: string | null;
  /** true when SERVE_MCP_BASE_URL (or an override) pinned the URL. */
  baseUrlExplicit: boolean;
  /** Roots that path/folder publishing may read from; undefined = anywhere readable. */
  allowedRoots?: string[];
  /** Force JavaScript off in HTML and static-folder previews. */
  stripScripts: boolean;
  showSessionIds: boolean;
}

export interface Rendered {
  body: string;
  contentType: string;
}
