import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { makeDeps } from "./helpers.ts";
import { Registry, type PublishParams } from "../src/registry.ts";
import { createApp } from "../src/http.ts";

type Deps = ReturnType<typeof makeDeps>;

function publish(d: Deps, slug: string, options: Partial<PublishParams> = {}) {
  const ingested = d.store.ingest({ type: "content", content: "# " + slug, filename: slug + ".md" });
  return d.registry.publish({ slug, ingested, sourceType: "content", ...options });
}

function database(d: Deps) {
  return new DatabaseSync(path.join(d.dataDir, "registry.sqlite"));
}

const group = { slugs: ["plan", "guide"], project: "shelf", createProjectName: "Shelf", pinnedSlugs: ["plan"] };

test("upgrade a legacy registry atomically, keep original IDs, reject unknown versions", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "serve-legacy-"));
  const db = new DatabaseSync(path.join(dir, "registry.sqlite"));
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE publications (
      id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, title TEXT NOT NULL, description TEXT,
      latest_artifact_id TEXT NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE artifacts (
      id TEXT PRIMARY KEY, publication_id TEXT NOT NULL REFERENCES publications(id), kind TEXT NOT NULL,
      mime_type TEXT NOT NULL, sha256 TEXT NOT NULL, title TEXT NOT NULL, filename TEXT NOT NULL,
      size_bytes INTEGER NOT NULL DEFAULT 0, source_type TEXT NOT NULL, source_label TEXT,
      renderer_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL);
    INSERT INTO publications VALUES('pub_a','a','A','old','art_a','["kept"]',1,'2025-01-01','2025-01-02');
    CREATE INDEX idx_project_recent ON publications(id);
  `);
  const fields = () =>
    db
      .prepare("PRAGMA table_info(publications)")
      .all()
      .map((row) => row.name);
  const version = () => db.prepare("PRAGMA user_version").get()?.user_version;
  assert.throws(() => new Registry(dir), /idx_project_recent/);
  assert(!fields().includes("project_id"));
  assert.equal(version(), 0);
  db.exec("DROP INDEX idx_project_recent");
  assert.throws(() => new Registry(dir), /consistency/);
  assert(!fields().includes("project_id"));
  db.exec(
    `INSERT INTO artifacts VALUES('art_a','pub_a','markdown','text/markdown','','A','a.md',2,'content',NULL,'{}','2025-01-02')`
  );
  for (let i = 0; i < 2; i++) {
    const registry = new Registry(dir);
    const pub = registry.getPublication("a")!;
    assert.equal(version(), 3);
    assert.deepEqual(pub.revisions, ["art_a"]);
    assert.equal(pub.id, "pub_a");
    assert.equal(pub.pinned, true);
    assert.deepEqual(pub.tags, ["kept"]);
    assert.equal(pub.updatedAt, "2025-01-02");
    assert.equal(pub.project, undefined);
    assert.equal(registry.getArtifact("art_a")?.live, false);
    registry.close();
  }
  db.exec("PRAGMA user_version=999");
  assert.throws(() => new Registry(dir), /Unsupported/);
  assert.equal(version(), 999);
});

test("one assignment creates one normal publication with one manifest and no member changes", (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const { registry: r, store } = d;
  const before = publish(d, "plan").publication;
  publish(d, "guide");
  publish(d, "other");
  assert.equal(r.setProject(group).changes.length, 2);
  assert(!r.getPublication("shelf"));
  const apply = { ...group, dryRun: false };
  assert.equal(r.setProject(apply).changes.length, 2);
  assert.equal(r.setProject(apply).changes.length, 0);
  const project = r.getPublication("shelf")!;
  assert.equal(project.kind, "project");
  assert.equal(project.memberCount, 2);
  assert.equal(project.revision, 1);
  assert.equal(project.revisions[0], project.latestArtifactId);
  assert.deepEqual(r.getPublication("plan"), { ...before, project: "shelf", projectSegment: "plan", projectPinned: true });
  assert.equal(r.listPublications().publications.length, 4);
  assert.deepEqual(
    r.listPublications({ scope: "shelf" }).publications.map((p) => p.slug),
    ["shelf", "other"]
  );
  assert.deepEqual(
    r.listPublications({ project: "shelf" }).publications.map((p) => p.slug),
    ["plan", "guide"]
  );
  assert.equal(r.listPublications({ kind: ["project"] }).publications.length, 1);
  const file = r.getArtifact(project.latestArtifactId)!;
  assert.equal(file.mimeType, "application/json");
  const raw = store.readSource(file.id, file.filename);
  assert.equal(r.projectView(file).manifest.members.find((m) => m.pinned)?.artifactId, before.latestArtifactId);
  publish(d, "other", { updateExisting: true });
  assert.equal(r.listPublications({ scope: "shelf" }).publications[0].slug, "other");
  const next = publish(d, "plan", { updateExisting: true, expectedLatestArtifactId: before.latestArtifactId });
  assert.equal(next.publication.revision, 2);
  assert.equal(next.project?.revision, 2);
  assert.equal(next.project?.createdAt, project.createdAt);
  assert.equal(next.project?.updatedAt, next.publication.updatedAt);
  assert.equal(next.publication.projectPinned, true);
  assert.equal(r.listPublications({ scope: "shelf" }).publications[0].slug, "shelf");
  assert.deepEqual(store.readSource(file.id, file.filename), raw);
  const snapshot = r.projectView(r.getArtifact(next.project!.latestArtifactId)!);
  assert.equal(snapshot.manifest.members.find((m) => m.pinned)?.artifactId, next.artifact.id);
});

test("membership changes update both projects exactly once and never cascade", (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const r = d.registry;
  publish(d, "plan");
  publish(d, "guide");
  r.setProject({ ...group, dryRun: false });
  const first = r.getPublication("shelf")!;
  const link = r.getPublication("plan")!;
  const move = { slugs: ["plan"], project: "new", createProjectName: "New", expectedProject: "shelf", dryRun: false };
  assert.throws(() => r.setProject({ ...move, expectedProject: null }), /expectedProject/);
  assert.throws(() => r.setProject({ ...move, slugs: ["plan", "missing"] }), /not found/);
  assert.throws(() => r.setProject({ ...move, slugs: ["shelf"] }), /inside projects/);
  assert.throws(() => r.setProject({ ...move, project: "guide" }), /in use/);
  assert.throws(() => r.setProject({ ...move, expectedArtifacts: { plan: "stale" } }), /changed/);
  assert(!r.getPublication("new"));
  assert.deepEqual(r.getPublication("shelf"), first);
  r.setProject(move);
  assert.equal(r.getPublication("shelf")!.revision, 2);
  assert.equal(r.getPublication("new")!.revision, 1);
  assert.deepEqual(r.getPublication("plan"), { ...link, project: "new", projectPinned: false });
  assert.throws(() => r.deletePublication("new"), /Move or remove/);
  r.setProject({ slugs: ["plan"], project: null, expectedProject: "new", dryRun: false });
  assert.equal(r.getPublication("new")!.memberCount, 0);
  assert.equal(r.deletePublication("new")?.length, 2);
  assert.equal(r.getPublication("plan")!.latestArtifactId, link.latestArtifactId);
  r.deletePublication("guide");
  assert.equal(r.getPublication("shelf")!.revision, 3);
  assert.equal(r.getPublication("shelf")!.memberCount, 0);
  const old = r.projectView(r.getArtifact(first.latestArtifactId)!);
  assert.equal(old.manifest.members.length, 2);
  assert.equal(old.routes.size, 1);
});

test("failed publish rolls back both pointers and cleans up only its own files", (t) => {
  const d = makeDeps();
  const db = database(d);
  t.after(() => {
    db.close();
    d.cleanup();
  });
  const child = publish(d, "plan", { project: "shelf", createProjectName: "Shelf" });
  const files = () => fs.readdirSync(d.store.root).sort();
  const before = files();
  assert.throws(() => publish(d, "shelf", { updateExisting: true }), /is a project/);
  assert.throws(() => publish(d, "plan", { updateExisting: true, project: "other" }), /belongs to/);
  assert.throws(() => publish(d, "plan", { updateExisting: true, expectedLatestArtifactId: "stale" }), /changed/);
  assert.throws(() => publish(d, "x", { project: "unknown" }), /not found/);
  assert(!d.registry.getPublication("x"));
  db.exec(`CREATE TRIGGER reject_update BEFORE INSERT ON artifacts WHEN NEW.kind='project'
    BEGIN SELECT RAISE(ABORT,'test failure'); END`);
  assert.throws(() => publish(d, "plan", { updateExisting: true }), /test failure/);
  assert.throws(() => d.registry.deletePublication("plan"), /test failure/);
  // A pre-upgrade writer updates its pointer or removes the artifact first.
  assert.throws(() => db.exec("UPDATE publications SET latest_artifact_id='bogus' WHERE slug='plan'"), /Reconnect/);
  assert.throws(() => db.exec("UPDATE publications SET latest_artifact_id='bogus' WHERE slug='shelf'"), /Reconnect/);
  assert.throws(() => db.exec("DELETE FROM artifacts WHERE kind='project'"), /Detach/);
  assert.throws(() => db.exec("DELETE FROM artifacts WHERE kind='markdown'"), /Detach/);
  assert.deepEqual(d.registry.getPublication("plan"), child.publication);
  assert.deepEqual(d.registry.getPublication("shelf"), child.project);
  assert.deepEqual(files(), before);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("home, global search, project links, compact member shell, and immutable project history", async (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const app = createApp(d);
  const put = (slug: string, body: object) =>
    app.request("/api/publications/" + slug + "/project", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const a = publish(d, "plan", { title: "Shelf · Plan <script>", description: "agent guide" });
  publish(d, "other");
  const create = { project: "shelf", createProjectName: "Shelf", pinnedSlugs: ["plan"] };
  assert.equal((await put("plan", { ...create, dryRun: true })).status, 200);
  assert(!d.registry.getPublication("shelf"));
  assert.equal((await put("plan", create)).status, 200);
  assert.equal((await put("plan", { project: "other" })).status, 409);
  const page = async (url: string) => (await app.request(url)).text();
  const home = await page("/");
  assert.match(home, /href="\/p\/shelf"/);
  assert.match(home, /href="\/p\/other"/);
  assert.doesNotMatch(home, /href="\/p\/plan"|No project/);
  assert.match(await page("/?q=agent"), /href="\/p\/shelf\/plan"/);
  assert.match(await page("/p/shelf"), /Open Plan &lt;script&gt;/);
  const shell = await page("/p/shelf/plan");
  assert.match(shell, /href="\/p\/shelf"/);
  assert.doesNotMatch(shell, /class="subbar"/);
  const project = d.registry.getPublication("shelf")!;
  const old = project.latestArtifactId;
  const remove = (slug: string) => {
    const p = d.registry.getPublication(slug)!;
    return app.request("/api/publications/" + slug, {
      method: "DELETE", headers: { "If-Match": `"${p.id}:${p.latestArtifactId}"` },
    });
  };
  assert.equal((await remove("shelf")).status, 409);
  assert.equal((await app.request("/api/publications?project=missing")).status, 404);
  assert.equal((await app.request("/api/publications?cursor=abc")).status, 400);
  const raw = await app.request("/raw/" + old);
  assert.equal(raw.status, 200);
  assert.match(await raw.text(), new RegExp(a.artifact.id));
  const history = `/p/shelf/r/${old}`;
  publish(d, "plan", { updateExisting: true });
  for (const slug of ["shelf", "shelf/plan"]) {
    const latest = await page(`/p/${slug}`);
    assert.match(latest, /selected>Latest · r2<\/option>/);
    assert.match(latest, /class="btn compact" aria-hidden="true">r2<\/span>/);
    const first = await page(`/p/${slug}/r/${slug === "shelf/plan" ? a.artifact.id : old}`);
    assert.match(first, /class="btn compact" aria-hidden="true">r1<\/span>/);
  }
  assert.match(await page(history), new RegExp("/p/shelf/plan/r/" + a.artifact.id));
  assert.doesNotMatch(await page(history), /data-detach>/);
  assert.equal((await app.request("/p/plan/r/" + old)).status, 404);
  assert.equal((await remove("plan")).status, 200);
  publish(d, "plan");
  const deleted = await page(history);
  assert.match(deleted, /Unavailable/);
  assert.doesNotMatch(deleted, /href="\/p\/shelf\/plan/);
});

test("project membership, tags and complete history cross the 200-row limit", (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const r = d.registry;
  const slugs = Array.from({ length: 205 }, (_, i) => "item-" + i);
  slugs.forEach((slug, i) => publish(d, slug, { tags: i === 0 ? ["rare", "other"] : [] }));
  r.setProject({ slugs, project: "docs", createProjectName: "Docs", dryRun: false });
  assert.equal(
    r.listPublications({ project: "docs", tags: ["rare", "other"], limit: 1 }).publications[0].slug,
    "item-0"
  );
  assert.equal(r.listPublications({ project: "docs", tags: ["rare", "missing"], limit: 1 }).publications.length, 0);
  const before = r.listPublications({ project: "docs", limit: 200 });
  const after = r.listPublications({ project: "docs", cursor: before.nextCursor });
  assert.equal(after.publications.length, 5);
  assert.equal(new Set([...before.publications, ...after.publications].map((p) => p.id)).size, 205);
  const project = r.getPublication("docs")!;
  assert.equal(project.memberCount, 205);
  assert.equal(r.projectView(r.getArtifact(project.latestArtifactId)!).manifest.members.length, 205);
});

test("a live file refresh does not advance either history", (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const file = path.join(d.dataDir, "live.md");
  fs.writeFileSync(file, "first");
  const ingested = d.store.ingest({ type: "path", path: file }, undefined, true);
  const { publication, project } = d.registry.publish({
    slug: "monitor",
    ingested,
    sourceType: "path",
    project: "runs",
    createProjectName: "Runs",
  });
  assert.equal(project?.liveCount, 1);
  fs.writeFileSync(file, "latest");
  assert.equal(d.store.readSource(ingested.id, ingested.filename).toString(), "latest");
  assert.deepEqual(d.registry.getPublication("monitor"), publication);
  assert.deepEqual(d.registry.getPublication("runs"), project);
});

test("project URLs survive conflicting names, moves and detachments without resolving unrelated slugs", async (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const app = createApp(d);
  const request = (path: string) => app.request(path);
  const redirect = async (from: string, to: string) => {
    const response = await request(from);
    assert.equal(response.status, 302, from);
    assert.equal(response.headers.get("location"), to);
    assert.equal(response.headers.get("cache-control"), "no-store");
  };
  const initial = publish(d, "serve-mcp-plan", { project: "serve-mcp", createProjectName: "Serve" });
  const url = "/p/serve-mcp/plan";
  const revision = "/r/" + initial.artifact.id;
  assert.match(await (await request("/p/serve-mcp")).text(), /href="\/p\/serve-mcp\/plan"/);
  assert.match(await (await request(url)).text(), new RegExp("/frame/" + initial.artifact.id));
  await redirect("/p/serve-mcp-plan?mode=all", url + "?mode=all");
  await redirect("/p/serve-mcp-plan" + revision, url + revision);
  await redirect(url + "/", url);
  publish(d, "plan", { project: "serve-mcp" });
  for (const slug of ["f", "r", "serve-mcp-r", "serve-mcp-f"]) publish(d, slug, { project: "serve-mcp" });
  publish(d, "other");
  for (const path of ["/p/serve-mcp/other", "/p/other/plan", url + "/extra", url + "/r", "/p/serve-mcp/~plan" + revision]) {
    assert.equal((await request(path)).status, 404, path);
  }
  const api = await request("/api/publications?project=serve-mcp&detail=summary");
  const { publications } = await api.json() as { publications: { previewUrl: string; latestArtifactId: string }[] };
  assert.equal(new Set(publications.map(p => p.previewUrl)).size, 6);
  for (const item of publications) {
    const path = new URL(item.previewUrl).pathname;
    assert.ok(path.startsWith("/p/serve-mcp/"));
    assert.match(await (await request(path)).text(), new RegExp("/frame/" + item.latestArtifactId));
  }
  d.registry.setProject({ slugs: ["serve-mcp-plan"], expectedProject: "serve-mcp", project: "drafts", createProjectName: "Drafts", dryRun: false });
  await redirect(url + revision, "/p/drafts/serve-mcp-plan" + revision);
  d.registry.setProject({ slugs: ["serve-mcp-plan"], expectedProject: "drafts", project: null, dryRun: false });
  await redirect(url, "/p/serve-mcp-plan");
  assert.equal((await request("/p/serve-mcp-plan")).status, 200);
  d.registry.setProject({ slugs: ["serve-mcp-plan"], project: "serve-mcp", dryRun: false });
  assert.match(await (await request(url)).text(), new RegExp("/frame/" + initial.artifact.id));
});

test("nested folder routes preserve escaped paths, pinned revisions and queries", async (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const dir = path.join(d.dataDir, "site");
  fs.mkdirSync(path.join(dir, "r", "f"), { recursive: true });
  fs.writeFileSync(path.join(dir, "r", "f", "a b.md"), "# doc");
  const create = () => d.registry.publish({
    slug: "demo-site", sourceType: "folder", project: "demo", createProjectName: "Demo", updateExisting: true,
    ingested: d.store.ingest({ type: "folder", path: dir }),
  });
  const first = create();
  create();
  const app = createApp(d);
  const root = "/p/demo/site";
  const revision = "/r/" + first.artifact.id;
  const suffix = "/f/r/f/a%20b.md?view=1&mode=wide";
  for (const rev of ["", revision]) {
    const path = root + rev + suffix;
    assert.equal((await app.request("/p/demo-site" + rev + suffix)).headers.get("location"), path);
    const page = await app.request(path);
    assert.equal(page.status, 200);
    const body = await page.text();
    assert.ok(body.includes('data-base="' + root + rev + '"'));
    assert.ok(body.includes('value="' + root + revision + suffix.replace("&", "&amp;") + '"'));
    assert.ok(body.includes('href="/p/demo"'));
    assert.equal((await app.request(root + rev + "/f/r?x=1")).headers.get("location"), root + rev + "/f/r/?x=1");
    assert.equal((await app.request(root + rev + "/f/nope")).status, 404);
    assert.equal((await app.request(root + rev + "/f/%ZZ")).status, 400);
  }
});

test("schema 1 route backfill keeps membership, timestamps and existing project revisions", (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const item = publish(d, "serve-mcp-plan", { project: "serve-mcp", createProjectName: "Serve" });
  const db = database(d);
  t.after(() => db.close());
  db.exec("DROP TRIGGER assign_project_route; DROP TABLE project_routes; PRAGMA user_version=1;");
  const rows = () => db.prepare("SELECT * FROM publications ORDER BY id").all();
  const before = rows();
  for (let i = 0; i < 2; i++) {
    const next = new Registry(d.dataDir);
    assert.deepEqual(next.resolveMember("serve-mcp", "plan"), item.publication);
    assert.deepEqual(next.getPublication("serve-mcp"), item.project);
    assert.deepEqual(rows(), before);
    assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 3);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    next.close();
  }
});

test("schema 2 preserves redirects after project deletion, recreation and member slug reuse", async (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const old = publish(d, "a-plan", { project: "a", createProjectName: "A" });
  d.registry.setProject({ slugs: ["a-plan"], project: "b", createProjectName: "B", expectedProject: "a", dryRun: false });
  const db = database(d);
  t.after(() => db.close());
  // Rebuild the previous layout, including the inactive route on A.
  db.exec(`
    DROP TRIGGER assign_project_route;
    DROP INDEX idx_route_member;
    ALTER TABLE project_routes RENAME TO saved;
    CREATE TABLE project_routes (
      project_id TEXT NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
      member_id TEXT NOT NULL REFERENCES publications(id) ON DELETE CASCADE,
      segment TEXT NOT NULL, PRIMARY KEY(project_id,member_id), UNIQUE(project_id,segment)
    );
    CREATE INDEX idx_route_member ON project_routes(member_id);
    INSERT INTO project_routes SELECT p.id,s.member_id,s.segment FROM saved s
      JOIN publications p ON p.slug=s.project_slug;
    DROP TABLE saved;
    CREATE TRIGGER assign_project_route AFTER UPDATE OF project_id ON publications BEGIN SELECT 1; END;
    PRAGMA user_version=2;
    CREATE TABLE project_routes_v2(dummy TEXT);
  `);
  assert.throws(() => new Registry(d.dataDir), /project_routes_v2/);
  assert.equal(db.prepare("PRAGMA user_version").get()?.user_version, 2);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM project_routes").get()?.n, 2);
  db.exec("DROP TABLE project_routes_v2");
  const registry = new Registry(d.dataDir);
  t.after(() => registry.close());
  const app = createApp({ ...d, registry });
  const original = "/p/a/plan";
  const revision = "/r/" + old.artifact.id;
  const verify = async () => {
    for (const tail of ["", revision]) {
      const res = await app.request(original + tail + "?mode=wide");
      assert.equal(res.status, 302);
      assert.equal(res.headers.get("location"), "/p/b/a-plan" + tail + "?mode=wide");
    }
  };
  await verify();
  registry.deletePublication("a");
  await verify();
  const other = publish({ ...d, registry }, "plan", { project: "a", createProjectName: "New A" });
  assert.equal(other.publication.projectSegment, "~plan");
  await verify();
  registry.deletePublication("a-plan");
  for (let i = 0; i < 2; i++) {
    const replacement = publish({ ...d, registry }, "a-plan", { project: "a" });
    assert.notEqual(replacement.publication.projectSegment, "plan");
    assert.equal((await app.request(original)).status, 404);
    assert.equal((await app.request(original + revision)).status, 404);
    registry.deletePublication("a-plan");
  }
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("stale cards cannot delete a new revision or a replacement with the same slug", async (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const app = createApp(d);
  const first = publish(d, "note", { project: "docs", createProjectName: "Docs" });
  const card = await (await app.request("/p/docs")).text();
  const tag = `"${first.publication.id}:${first.artifact.id}"`;
  assert.ok(card.includes(`data-id="${first.publication.id}" data-current="${first.artifact.id}"`));
  assert.match(card, /If-Match/);
  const remove = (value: string) => app.request("/api/publications/note", {
    method: "DELETE", headers: { "If-Match": value },
  });
  const next = publish(d, "note", { updateExisting: true });
  assert.equal((await remove("*")).status, 400);
  assert.equal((await remove(tag)).status, 412);
  assert.equal((await remove(`"pub_wrong:${next.artifact.id}"`)).status, 412);
  assert.deepEqual(d.registry.getPublication("docs"), next.project);
  assert.deepEqual(d.registry.getPublication("note"), next.publication);
  for (const id of next.publication.revisions) assert.ok(fs.existsSync(d.store.dirFor(id)));
  assert.equal((await remove(`"${next.publication.id}:${next.artifact.id}"`)).status, 200);
  const replacement = publish(d, "note");
  assert.equal((await remove(tag)).status, 412);
  assert.deepEqual(d.registry.getPublication("note"), replacement.publication);
});

test("script-disabled folder listings pin child and parent links to the displayed snapshot", async (t) => {
  const d = makeDeps();
  t.after(d.cleanup);
  const dir = path.join(d.dataDir, "versions");
  fs.mkdirSync(path.join(dir, "a #"), { recursive: true });
  const save = (text: string) => {
    fs.writeFileSync(path.join(dir, "a #", "file.txt"), text);
    return d.registry.publish({
      ingested: d.store.ingest({ type: "folder", path: dir }, undefined, false), sourceType: "folder",
      slug: "docs-site", project: "docs", createProjectName: "Docs", updateExisting: true,
      renderer: { options: { allowScripts: false } },
    });
  };
  const old = save("first");
  save("second");
  const app = createApp(d);
  const base = "/p/docs/site/r/" + old.artifact.id + "/f/";
  const frame = "/frame/" + old.artifact.id + "/a%20%23/";
  const listing = await (await app.request(frame)).text();
  assert.ok(listing.includes(`target="_top" href="${base}"`));
  const child = base + "a%20%23/file.txt";
  assert.ok(listing.includes(`target="_top" href="${child}"`));
  const shell = await (await app.request(child)).text();
  assert.ok(shell.includes(`src="${frame}file.txt"`));
  assert.equal(await (await app.request(frame + "file.txt")).text(), "first");
});
