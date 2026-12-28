import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type {
  Artifact,
  ArtifactKind,
  Ingested,
  Publication,
  ProjectManifest,
  ProjectMember,
  RendererRef,
  Source,
  SourceContext,
  Session,
} from "./types.ts";
import { ArtifactStore } from "./store.ts";
import { initializeSchema } from "./schema.ts";

interface WriteContext {
  time: string;
  staged: string[];
}

export interface SetProjectParams {
  slugs: string[];
  project: string | null;
  createProjectName?: string;
  expectedProject?: string | null;
  expectedArtifacts?: Record<string, string>;
  pinnedSlugs?: string[];
  dryRun?: boolean;
}

export class RegistryError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface PublishParams {
  project?: string;
  createProjectName?: string;
  expectedLatestArtifactId?: string;
  ingested: Ingested;
  title?: string;
  description?: string;
  slug?: string;
  updateExisting?: boolean;
  tags?: string[];
  renderer?: RendererRef;
  sourceType: Source["type"];
  sourceLabel?: string;
  context?: SourceContext;
  session?: Session;
}

export interface ListParams {
  scope?: "all" | "shelf";
  project?: string;
  query?: string;
  tags?: string[];
  kind?: ArtifactKind[];
  limit?: number;
  cursor?: string;
  orderBy?: "createdAt" | "updatedAt" | "title";
  order?: "asc" | "desc";
}

interface PublicationRow {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  latest_artifact_id: string;
  tags_json: string;
  pinned: number;
  created_at: string;
  updated_at: string;
  project_id: string | null;
  project_slug: string | null;
  project_segment: string | null;
  project_pinned: number;
  member_count?: number;
  live_count?: number;
  latest_change?: string;
  latest_kind?: string;
  latest_context?: string;
  latest_live?: number;
}

interface ArtifactRow {
  id: string;
  publication_id: string;
  kind: string;
  mime_type: string;
  sha256: string;
  title: string;
  filename: string;
  size_bytes: number;
  source_type: string;
  source_label: string | null;
  context_json: string | null;
  renderer_json: string;
  created_at: string;
  live: number;
}

// WAL so several serve-mcp processes (one per agent) can share one data dir.
export class Registry {
  private db: DatabaseSync;
  private store: ArtifactStore;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.store = new ArtifactStore(dataDir);
    this.db = new DatabaseSync(path.join(dataDir, "registry.sqlite"));
    // Wait instead of throwing SQLITE_BUSY when several agent processes collide.
    this.db.exec("PRAGMA busy_timeout = 5000;");
    // The WAL switch needs exclusive access and ignores busy_timeout; it only
    // contends on a brand-new db, where whichever process wins converts for all.
    for (let attempt = 0; attempt < 20; attempt++) {
      try {
        this.db.exec("PRAGMA journal_mode = WAL;");
        break;
      } catch {
        const until = Date.now() + 25;
        while (Date.now() < until);
      }
    }
    try {
      initializeSchema(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  private one<T>(sql: string, ...bind: (string | number | null)[]): T | undefined {
    return this.db.prepare(sql).get(...bind) as T | undefined;
  }

  private many<T>(sql: string, ...bind: (string | number | null)[]): T[] {
    return this.db.prepare(sql).all(...bind) as unknown as T[];
  }

  // One writer holds the lock from the membership check through the last
  // manifest. Track only this attempt's new files, never a live source path.
  private write<T>(commit: (tx: WriteContext) => T, staged: string[] = []): T {
    try {
      this.db.exec("BEGIN IMMEDIATE");
      try {
        const last = this.one<{ t: string | null }>("SELECT MAX(updated_at) t FROM publications")?.t;
        const time = new Date(Math.max(Date.now(), last ? Date.parse(last) + 1 : 0)).toISOString();
        const result = commit({ time, staged });
        this.db.exec("COMMIT");
        return result;
      } catch (error) {
        this.db.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      for (const id of staged) {
        if (!this.getArtifact(id)) this.store.remove(id);
      }
      throw error;
    }
  }

  publish(params: PublishParams) {
    return this.write(
      (tx) => {
        if (params.ingested.kind === "project")
          throw new RegistryError("KIND_CONFLICT", "Use artifact_set_project to create a project");
        let slug = slugify(params.slug ?? params.title ?? params.ingested.filename);
        if (!params.slug) slug = this.uniqueSlug(slug, params.project);
        const old = this.getPublication(slug);
        if (old?.kind === "project")
          throw new RegistryError("KIND_CONFLICT", `"${slug}" is a project. Publish to a member slug.`);
        if (old && !params.updateExisting) {
          throw new RegistryError(
            "SLUG_CONFLICT",
            `publication "${slug}" already exists. Pass updateExisting: true to add a revision, or choose another slug`
          );
        }
        if (params.expectedLatestArtifactId && params.expectedLatestArtifactId !== old?.latestArtifactId) {
          throw new RegistryError("STALE_REVISION", `"${slug}" has changed. Check the latest revision.`);
        }
        if (old && params.project !== undefined && params.project !== old.project) {
          throw new RegistryError(
            "PROJECT_MISMATCH",
            `"${slug}" belongs to ${old.project ?? "the shelf"}. Use artifact_set_project to move it.`
          );
        }
        if (params.createProjectName && !params.project)
          throw new RegistryError("INVALID_PROJECT", "Specify the project slug to create");
        if (
          params.createProjectName &&
          old?.project &&
          this.requireProject(old.project).title !== params.createProjectName.trim()
        ) {
          throw new RegistryError("SLUG_CONFLICT", "The requested project slug already has a different name");
        }
        this.save(tx, slug, old, params);
        const parent = old?.project ?? params.project;
        if (parent) {
          if (old) {
            this.reviseProject(tx, parent, `Updated ${params.title ?? old.title} · r${old.revision + 1}`);
          } else {
            this.assign(tx, {
              project: parent,
              slugs: [slug],
              createProjectName: params.createProjectName,
              dryRun: false,
            });
          }
        }
        return {
          publication: this.getPublication(slug)!,
          artifact: this.getArtifact(params.ingested.id)!,
          project: parent ? this.getPublication(parent)! : undefined,
        };
      },
      [params.ingested.id]
    );
  }

  // This low-level insert is also used for project.json. It never recurses.
  private save(tx: WriteContext, slug: string, old: Publication | null, params: PublishParams) {
    const { ingested: a, description, tags = [], renderer = {}, sourceType, sourceLabel, context = {} } = params;
    const id = old?.id ?? `pub_${randomBytes(9).toString("base64url")}`;
    const title = params.title ?? old?.title ?? a.filename;
    const tagsJson = JSON.stringify(mergeTags(old?.tags ?? [], tags));
    if (!old) {
      this.db
        .prepare(`INSERT INTO publications (id,slug,title,description,latest_artifact_id,tags_json,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?)`)
        .run(id, slug, title, description ?? null, a.id, tagsJson, tx.time, tx.time);
    }
    this.db
      .prepare(`INSERT INTO artifacts (id, publication_id, kind, mime_type, sha256, title, filename, size_bytes,
      source_type, source_label, context_json, renderer_json, created_at, live)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(
        a.id,
        id,
        a.kind,
        a.mimeType,
        a.sha256,
        title,
        a.filename,
        a.sizeBytes,
        sourceType,
        sourceLabel ?? null,
        JSON.stringify(context),
        JSON.stringify(renderer),
        tx.time,
        a.live ? 1 : 0
      );
    if (params.session) this.linkSession(a.id, params.session);
    if (old) {
      this.db
        .prepare(`UPDATE publications SET latest_artifact_id=?, updated_at=?, title=?,
        description=COALESCE(?,description), tags_json=? WHERE id=?`)
        .run(a.id, tx.time, title, description ?? null, tagsJson, id);
    }
    return id;
  }

  private uniqueSlug(base: string, reserved?: string): string {
    if (base !== reserved && !this.getPublication(base)) return base;
    for (let i = 2; ; i++) {
      const candidate = `${base.slice(0, 63 - String(i).length)}-${i}`;
      if (candidate !== reserved && !this.getPublication(candidate)) return candidate;
    }
  }

  private requireProject(slug: string): Publication {
    const p = this.getPublication(slug);
    if (!p || p.slug !== slug || p.kind !== "project")
      throw new RegistryError("PROJECT_NOT_FOUND", `Project "${slug}" not found`);
    return p;
  }

  private members(where: string, arg: string): ProjectMember[] {
    const rows = this.many<Omit<ProjectMember, "live" | "pinned"> & { live: number; pinned: number }>(
      `
      SELECT p.id publicationId, p.slug, p.title, p.description, p.latest_artifact_id artifactId,
        (SELECT COUNT(*) FROM artifacts r WHERE r.publication_id=p.id) revision,
        p.updated_at updatedAt, a.kind, a.filename, a.live, p.project_pinned pinned
      FROM publications p JOIN artifacts a ON a.id=p.latest_artifact_id
      WHERE ${where} ORDER BY p.updated_at DESC, p.id`,
      arg
    );
    return rows.map((m) => ({
      ...m,
      description: m.description ?? undefined,
      live: Boolean(m.live),
      pinned: Boolean(m.pinned),
    }));
  }

  private reviseProject(
    tx: WriteContext,
    slug: string,
    change: string,
    first?: { name: string; members: ProjectMember[] }
  ) {
    const old = first ? null : this.requireProject(slug);
    const members = first?.members ?? this.members("p.project_id=?", old!.id);
    const manifest: ProjectManifest = { version: 1, slug, change, members };
    const ingested = this.store.ingest({
      type: "content",
      filename: "project.json",
      mimeType: "application/json",
      content: JSON.stringify(manifest),
    });
    tx.staged.push(ingested.id);
    return this.save(tx, slug, old, {
      ingested: { ...ingested, kind: "project" },
      title: first?.name,
      sourceType: "content",
      sourceLabel: change,
    });
  }

  setProject(params: SetProjectParams) {
    return this.write((tx) => this.assign(tx, params));
  }

  private assign(tx: WriteContext, params: SetProjectParams) {
    const { slugs, project, createProjectName, expectedArtifacts, expectedProject = null, dryRun = true } = params;
    const requested = new Set(slugs);
    const pins = params.pinnedSlugs && new Set(params.pinnedSlugs);
    if (!slugs.length || requested.size !== slugs.length || (pins && [...pins].some((s) => !requested.has(s)))) {
      throw new RegistryError("INVALID_BATCH", "Supply distinct publication slugs with pins drawn from that selection");
    }
    if (project !== null && (!project || slugify(project) !== project)) {
      throw new RegistryError("INVALID_PROJECT", "Use a stable lowercase project slug");
    }
    if (project === null && (createProjectName || pins?.size)) {
      throw new RegistryError("INVALID_PROJECT", "Cannot create or pin when removing membership");
    }
    const target = project ? this.getPublication(project) : null;
    const name = createProjectName?.trim();
    if (target && (target.kind !== "project" || target.slug !== project || (name && name !== target.title))) {
      throw new RegistryError("SLUG_CONFLICT", `"${project}" is already in use`);
    }
    if (project && !target && !name)
      throw new RegistryError(
        "PROJECT_NOT_FOUND",
        `Project "${project}" not found. To create it supply createProjectName.`
      );
    const changes = [];
    const affected = new Set<string>();
    for (const slug of slugs) {
      const item = this.getPublication(slug);
      if (!item || item.slug !== slug) throw new RegistryError("NOT_FOUND", `Publication "${slug}" not found`);
      if (item.kind === "project")
        throw new RegistryError("NESTED_PROJECT", "Projects cannot be grouped inside projects");
      if (expectedArtifacts && expectedArtifacts[slug] !== item.latestArtifactId) {
        throw new RegistryError("STALE_REVISION", `"${slug}" changed. Review the selection again.`);
      }
      const from = item.project ?? null;
      const pinned = !!project && (pins ? pins.has(slug) : from === project && !!item.projectPinned);
      if (from === project && pinned === !!item.projectPinned) continue;
      if (from !== expectedProject)
        throw new RegistryError(
          "PROJECT_MISMATCH",
          `"${slug}" belongs to ${from ?? "the shelf"}. Check expectedProject.`
        );
      changes.push({ slug, from, to: project, pinned, latestArtifactId: item.latestArtifactId });
      if (from) affected.add(from);
      if (project) affected.add(project);
    }
    const create = !!project && !target;
    const result = { dryRun, project, create, changes, affectedProjects: [...affected] };
    if (dryRun || !changes.length) return result;
    let id = target?.id ?? null;
    const subject = changes.length === 1 ? changes[0].slug : `${changes.length} publications`;
    if (create && project) {
      const members = this.members("p.slug IN (SELECT value FROM json_each(?))", JSON.stringify(slugs));
      for (const m of members) m.pinned = !!pins?.has(m.slug);
      id = this.reviseProject(tx, project, `Added ${subject}`, { name: name!, members });
    }
    const update = this.db.prepare("UPDATE publications SET project_id=?, project_pinned=? WHERE slug=?");
    for (const change of changes) update.run(id, Number(change.pinned), change.slug);
    for (const slug of affected) {
      if (create && slug === project) continue;
      const action = slug !== project ? "Removed" : expectedProject === project ? "Updated pins for" : "Added";
      this.reviseProject(tx, slug, `${action} ${subject}`);
    }
    return result;
  }

  getPublication(slugOrId: string): Publication | null {
    const row = this.one<PublicationRow>(`${SELECT_PUBLICATIONS} WHERE p.slug = ? OR p.id = ?`, slugOrId, slugOrId);
    return row ? this.pubFromRow(row) : null;
  }

  resolveMember(project: string, segment: string): Publication | null {
    const row = this.one<PublicationRow>(`${SELECT_PUBLICATIONS}
      JOIN project_routes route ON route.member_id=p.id
      WHERE route.project_slug=? AND route.segment=?`, project, segment);
    return row ? this.pubFromRow(row) : null;
  }

  getArtifact(id: string): Artifact | null {
    const row = this.one<ArtifactRow>("SELECT * FROM artifacts WHERE id=?", id);
    return row ? artifactFromRow(row) : null;
  }

  projectView(artifact: Artifact) {
    if (artifact.kind !== "project") throw new RegistryError("KIND_CONFLICT", "Expected a project");
    const manifest = JSON.parse(
      this.store.readSource(artifact.id, artifact.filename).toString("utf8")
    ) as ProjectManifest;
    if (manifest.version !== 1) throw new RegistryError("UNSUPPORTED_MANIFEST", "Unsupported project format");
    const sources = this.many<{ id: string; remote?: string; publisher?: string; segment: string | null }>(
      `SELECT a.id, json_extract(a.context_json,'$.git.remote') remote,
        json_extract(a.context_json,'$.publisher') publisher, r.segment
       FROM json_each(?) m JOIN artifacts a ON a.id=json_extract(m.value,'$.artifactId')
       AND a.publication_id=json_extract(m.value,'$.publicationId')
       LEFT JOIN project_routes r ON r.member_id=a.publication_id AND r.project_slug=?`,
      JSON.stringify(manifest.members), manifest.slug
    );
    const routes = new Map(sources.map((a) => [a.id, a.segment]));
    const repos = new Set(
      sources
        .map((a) => a.remote?.match(/^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/)?.[1])
        .filter(Boolean)
    );
    const repository = repos.size === 1 ? [...repos][0] : undefined;
    const history = this.many<{ id: string; createdAt: string; change: string }>(
      "SELECT id, created_at createdAt, source_label change FROM artifacts WHERE publication_id=? ORDER BY created_at, rowid",
      artifact.publicationId
    );
    const publishers = new Map(sources.map(a => [a.id, a.publisher ? JSON.parse(a.publisher) as SourceContext["publisher"] : undefined]));
    return { manifest, routes, history, repository, publishers };
  }

  private revisionIds(pubId: string): string[] {
    return this.many<{ id: string }>(
      "SELECT id FROM artifacts WHERE publication_id=? ORDER BY created_at, rowid",
      pubId
    ).map((row) => row.id);
  }

  listPublications(params: ListParams = {}): { publications: Publication[]; nextCursor?: string } {
    const { query, tags, kind, project, scope, limit = 50, cursor, orderBy = "updatedAt", order = "desc" } = params;
    const cols = { createdAt: "p.created_at", updatedAt: "p.updated_at", title: "p.title" };
    const col = cols[orderBy] ?? cols.updatedAt;
    const dir = order === "asc" ? "ASC" : "DESC";
    const offset = Number(cursor ?? 0);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1) {
      throw new RegistryError("INVALID_PAGE", "Invalid limit or cursor");
    }
    const where: string[] = [];
    const bind: (string | number)[] = [];
    if (project !== undefined) {
      if (scope === "shelf") throw new RegistryError("INVALID_SCOPE", "Choose either a project or the shelf");
      where.push("p.project_id=?");
      bind.push(this.requireProject(project).id);
    } else if (scope === "shelf") where.push("p.project_id IS NULL");
    if (query) {
      where.push("(p.title LIKE ? OR p.slug LIKE ? OR p.description LIKE ?)");
      const like = `%${query}%`;
      bind.push(like, like, like);
    }
    if (kind?.length) {
      where.push(`a.kind IN (${kind.map(() => "?").join(",")})`);
      bind.push(...kind);
    }
    for (const tag of tags ?? []) {
      where.push("EXISTS (SELECT 1 FROM json_each(p.tags_json) WHERE value=?)");
      bind.push(tag);
    }
    const rows = this.many<PublicationRow>(
      `${SELECT_PUBLICATIONS} ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY ${project ? "p.project_pinned" : "p.pinned"} DESC, ${col} ${dir}, p.id LIMIT ? OFFSET ?`,
      ...bind,
      limit + 1,
      offset
    );
    return {
      publications: rows.slice(0, limit).map((row) => this.pubFromRow(row)),
      nextCursor: rows.length > limit ? String(offset + limit) : undefined,
    };
  }

  private pubFromRow(row: PublicationRow): Publication {
    const revisions = this.revisionIds(row.id);
    return {
      id: row.id,
      slug: row.slug,
      title: row.title,
      description: row.description ?? undefined,
      latestArtifactId: row.latest_artifact_id,
      revisions,
      revision: revisions.length,
      tags: JSON.parse(row.tags_json),
      pinned: Boolean(row.pinned),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      project: row.project_slug ?? undefined,
      projectSegment: row.project_segment ?? undefined,
      projectPinned: row.project_id ? Boolean(row.project_pinned) : undefined,
      memberCount: row.member_count ?? undefined,
      liveCount: row.live_count ?? undefined,
      lastChange: row.latest_kind === "project" ? row.latest_change : undefined,
      kind: row.latest_kind as ArtifactKind | undefined,
      context: row.latest_context ? JSON.parse(row.latest_context) : undefined,
      live: Boolean(row.latest_live),
    };
  }

  linkSession(id: string, session: Session) {
    this.db.prepare("INSERT INTO publisher_sessions (artifact_id,agent,session_id,cwd) VALUES (?,?,?,?)")
      .run(id, session.agent, session.id, session.cwd);
  }

  recordPublishHook(id: string, session: Session, model?: string) {
    this.write(() => {
      const artifact = this.getArtifact(id);
      if (!artifact || artifact.kind === "project") return;
      const { publisher } = artifact.context;
      if (publisher && (publisher.via !== "stdio" || publisher.agent !== session.agent)) return;
      const existing = this.getSession(id);
      if (existing && (existing.agent !== session.agent || existing.id !== session.id)) return;
      if (!existing) this.linkSession(id, session);
      else this.db.prepare("UPDATE publisher_sessions SET cwd=? WHERE artifact_id=?").run(session.cwd, id);
      artifact.context.publisher = {
        agent: session.agent, via: "stdio", source: "hook", model: model ?? publisher?.model, resumable: true,
      };
      this.db.prepare("UPDATE artifacts SET context_json=? WHERE id=?").run(JSON.stringify(artifact.context), id);
    });
  }

  getSession(id: string) {
    return this.one<Session>("SELECT agent, session_id AS id, cwd FROM publisher_sessions WHERE artifact_id=?", id);
  }

  forgetSession(id: string) {
    return this.write(() => {
      const result = this.db.prepare("DELETE FROM publisher_sessions WHERE artifact_id=?").run(id);
      if (result.changes) this.db.prepare(
        "UPDATE artifacts SET context_json=json_remove(context_json,'$.publisher.resumable') WHERE id=?"
      ).run(id);
      return Boolean(result.changes);
    });
  }

  /** Return only this publication's file IDs. Callers retire them after commit. */
  deletePublication(slugOrId: string, expected?: { id: string; latestArtifactId: string }): string[] | null {
    return this.write((tx) => {
      const pub = this.getPublication(slugOrId);
      if (!pub) return null;
      if (expected && (pub.id !== expected.id || pub.latestArtifactId !== expected.latestArtifactId)) {
        throw new RegistryError("STALE_REVISION", "This publication changed. Refresh and review it before deleting.");
      }
      if (pub.kind === "project" && pub.memberCount) {
        throw new RegistryError("PROJECT_NOT_EMPTY", "Move or remove the members before deleting this project");
      }
      if (pub.project) {
        this.db.prepare("UPDATE publications SET project_id=NULL,project_pinned=0 WHERE id=?").run(pub.id);
      }
      this.db.prepare("DELETE FROM artifacts WHERE publication_id=?").run(pub.id);
      this.db.prepare("DELETE FROM publications WHERE id=?").run(pub.id);
      if (pub.project) this.reviseProject(tx, pub.project, `Deleted ${pub.title}`);
      return pub.revisions;
    });
  }

  close(): void {
    this.db.close();
  }
}

const SELECT_PUBLICATIONS = `SELECT p.*, a.kind AS latest_kind, a.context_json AS latest_context,
  a.live AS latest_live, a.source_label AS latest_change, parent.slug AS project_slug, r.segment AS project_segment,
  CASE WHEN a.kind='project' THEN (SELECT COUNT(*) FROM publications m WHERE m.project_id=p.id) END member_count,
  CASE WHEN a.kind='project' THEN (SELECT COUNT(*) FROM publications m JOIN artifacts ma
    ON ma.id=m.latest_artifact_id WHERE m.project_id=p.id AND ma.live=1) END live_count
  FROM publications p JOIN artifacts a ON a.id=p.latest_artifact_id AND a.publication_id=p.id
  LEFT JOIN publications parent ON parent.id=p.project_id
  LEFT JOIN project_routes r ON r.project_slug=parent.slug AND r.member_id=p.id`;

export function slugify(text: string): string {
  const slug = String(text)
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug || `pub-${randomBytes(4).toString("hex")}`;
}

function mergeTags(a: string[], b: string[]): string[] {
  return [...new Set([...a, ...b])];
}

function artifactFromRow(row: ArtifactRow): Artifact {
  return {
    id: row.id,
    publicationId: row.publication_id,
    kind: row.kind as ArtifactKind,
    mimeType: row.mime_type,
    sha256: row.sha256,
    title: row.title,
    filename: row.filename,
    sizeBytes: row.size_bytes,
    source: { type: row.source_type as Source["type"], label: row.source_label ?? undefined },
    context: JSON.parse(row.context_json ?? "{}"),
    renderer: JSON.parse(row.renderer_json),
    createdAt: row.created_at,
    live: Boolean(row.live),
  };
}

export function publicationPath(pub: Pick<Publication, "slug" | "project" | "projectSegment">) {
  return pub.project && pub.projectSegment
    ? `/p/${encodeURIComponent(pub.project)}/${encodeURIComponent(pub.projectSegment)}`
    : `/p/${encodeURIComponent(pub.slug)}`;
}

export function publicationWithUrls(pub: Publication, baseUrl: string) {
  return {
    ...pub,
    previewUrl: baseUrl + publicationPath(pub),
    projectUrl: pub.project ? `${baseUrl}/p/${pub.project}` : undefined,
    resourceUri: `publication://${pub.slug}`,
  };
}

export function publicationSummary(pub: Publication, baseUrl: string) {
  const {
    slug,
    title,
    kind,
    revision,
    latestArtifactId,
    updatedAt,
    live,
    project,
    projectPinned,
    memberCount,
    liveCount,
    lastChange,
  } = pub;
  return {
    id: pub.id,
    slug,
    title,
    kind,
    revision,
    latestArtifactId,
    updatedAt,
    live,
    project,
    projectPinned,
    memberCount,
    liveCount,
    lastChange,
    previewUrl: baseUrl + publicationPath(pub),
  };
}

export function artifactWithUrls(artifact: Artifact, baseUrl: string) {
  return {
    ...artifact,
    previewUrl: `${baseUrl}/frame/${artifact.id}`,
    rawUrl: `${baseUrl}/raw/${artifact.id}`,
    resourceUri: `artifact://${artifact.id}`,
  };
}
