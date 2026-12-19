import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp.ts";
import { makeDeps } from "./helpers.ts";

async function connect() {
  const deps = makeDeps();
  const mcp = createMcpServer(deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test", version: "0" });
  await Promise.all([mcp.connect(serverTransport), client.connect(clientTransport)]);
  return { ...deps, client };
}

interface PublishStructured {
  publication: { slug: string; revisions: string[] };
  artifact: { kind: string };
  urls: { raw: string; preview: string };
}

test("server advertises instructions steering agents to the shelf", async () => {
  const { client, cleanup } = await connect();
  const instructions = client.getInstructions();
  assert.ok(instructions);
  assert.match(instructions, /artifact_publish/);
  assert.match(instructions, /preview URL/);
  await client.close();
  cleanup();
});

test("path sources publish live by default, content stays stored", async () => {
  const { client, cleanup, config } = await connect();
  const src = path.join(config.dataDir, "live-default.md");
  fs.writeFileSync(src, "# live");
  const pub = await client.callTool({
    name: "artifact_publish",
    arguments: { source: { type: "path", path: src } },
  });
  assert.equal((pub.structuredContent as { artifact: { live: boolean } }).artifact.live, true);

  const frozen = await client.callTool({
    name: "artifact_publish",
    arguments: { source: { type: "path", path: src }, slug: "frozen", live: false },
  });
  assert.equal((frozen.structuredContent as { artifact: { live: boolean } }).artifact.live, false);

  const content = await client.callTool({
    name: "artifact_publish",
    arguments: { source: { type: "content", content: "x", filename: "x.md" } },
  });
  assert.equal((content.structuredContent as { artifact: { live: boolean } }).artifact.live, false);
  await client.close();
  cleanup();
});

test("artifact_publish + artifact_list + resources round trip", async () => {
  const { client, cleanup } = await connect();

  const pub = await client.callTool({
    name: "artifact_publish",
    arguments: {
      source: { type: "content", filename: "note.md", content: "# Note" },
      title: "A Note",
      slug: "a-note",
      tags: ["test"],
    },
  });
  const pubContent = pub.content as { type: string; text?: string; uri?: string }[];
  assert.equal(pub.isError ?? false, false);
  assert.match(pubContent[0]!.text!, /Published: http:\/\/127\.0\.0\.1:\d+\/p\/a-note/);
  assert.equal(pubContent[1]!.type, "resource_link");
  const structured = pub.structuredContent as unknown as PublishStructured;
  assert.equal(structured.publication.slug, "a-note");
  assert.match(structured.urls.raw, /\/raw\/art_/);

  const rev = await client.callTool({
    name: "artifact_publish",
    arguments: {
      source: { type: "content", filename: "note.md", content: "# Note v2" },
      slug: "a-note",
      updateExisting: true,
    },
  });
  assert.equal((rev.structuredContent as unknown as PublishStructured).publication.revisions.length, 2);

  const conflict = await client.callTool({
    name: "artifact_publish",
    arguments: { source: { type: "content", filename: "note.md", content: "x" }, slug: "a-note" },
  });
  assert.equal(conflict.isError, true);
  assert.match((conflict.content as { text: string }[])[0]!.text, /updateExisting/);

  const list = await client.callTool({ name: "artifact_list", arguments: {} });
  assert.match((list.content as { text: string }[])[0]!.text, /A Note \[markdown\]/);

  const resources = await client.listResources();
  const uris = resources.resources.map((r) => r.uri);
  assert.deepEqual(uris.sort(), ["registry://publications", "skill://publish-artifact"]);

  const read = await client.readResource({ uri: "publication://a-note" });
  const doc = JSON.parse((read.contents[0] as { text: string }).text);
  assert.equal(doc.slug, "a-note");
  assert.match(doc.previewUrl, /\/p\/a-note$/);

  const artUri = pubContent[1]!.uri!;
  const rawRead = await client.readResource({ uri: artUri });
  assert.equal((rawRead.contents[0] as { text: string }).text, "# Note");

  await client.close();
  cleanup();
});

test("the published skill is discoverable and its examples work against the advertised tools", async (t) => {
  const { client, registry, cleanup } = await connect();
  t.after(async () => { await client.close(); cleanup(); });
  const { resources } = await client.listResources();
  const skill = resources.find(r => r.uri === "skill://publish-artifact")!;
  assert.equal(skill.mimeType, "text/markdown");
  assert.ok(client.getInstructions()?.includes(skill.uri));
  const { contents } = await client.readResource({ uri: skill.uri });
  assert.ok("text" in contents[0]);
  const body = contents[0].text;
  assert.equal(typeof body, "string");
  assert.equal(body, fs.readFileSync(new URL("../skills/publish-artifact/SKILL.md", import.meta.url), "utf8"));
  const examples = Array.from(String(body).matchAll(/```json\n([\s\S]*?)\n```/g), m => JSON.parse(m[1]));
  const [publish, move] = examples;
  const first = await client.callTool({ name: "artifact_publish", arguments: publish });
  assert.equal(first.isError ?? false, false);
  const { publication, urls } = first.structuredContent as unknown as PublishStructured;
  assert.equal(publication.slug, "study-report");
  assert.equal(new URL(urls.preview).pathname, "/p/study/report");
  await client.callTool({ name: "artifact_publish", arguments: {
    project: "archive", createProjectName: "Archive", slug: "archived-note", source: publish.source,
  } });
  const preview = await client.callTool({ name: "artifact_set_project", arguments: move });
  assert.equal(preview.isError ?? false, false);
  assert.equal(registry.getPublication(publication.slug)?.project, "study");
  const applied = await client.callTool({ name: "artifact_set_project", arguments: {
    ...move, dryRun: false, expectedArtifacts: { [publication.slug]: publication.revisions[0] },
  } });
  assert.equal(applied.isError ?? false, false);
  const member = registry.getPublication(publication.slug)!;
  assert.equal(member.project, "archive");
  assert.equal(member.projectPinned, true);
  assert.deepEqual(member.revisions, publication.revisions);
});

test("artifact_delete removes publication, revisions, and files", async () => {
  const { client, store, cleanup } = await connect();
  const pub = await client.callTool({
    name: "artifact_publish",
    arguments: { source: { type: "content", filename: "gone.md", content: "# g" }, slug: "gone" },
  });
  const artifactId = (pub.structuredContent as { artifact: { id: string } }).artifact.id;
  assert.ok(fs.existsSync(store.dirFor(artifactId)));

  const del = await client.callTool({ name: "artifact_delete", arguments: { slug: "gone" } });
  assert.equal(del.isError ?? false, false);
  assert.match((del.content as { text: string }[])[0]!.text, /Deleted "gone" \(1 revision\)/);
  assert.equal(fs.existsSync(store.dirFor(artifactId)), false);

  const list = await client.callTool({ name: "artifact_list", arguments: {} });
  assert.match((list.content as { text: string }[])[0]!.text, /shelf is empty/);

  const missing = await client.callTool({ name: "artifact_delete", arguments: { slug: "gone" } });
  assert.equal(missing.isError, true);
  await client.close();
  cleanup();
});


test("agents can discover, preview assignment and publish one revision into a project", async (t) => {
  const { client, cleanup } = await connect();
  t.after(async () => {
    await client.close();
    cleanup();
  });
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const source = { type: "content", filename: "plan.md", content: "# Plan" };
  await call("artifact_publish", { source, slug: "plan" });
  const batch = { project: "shelf", slugs: ["plan"], createProjectName: "Shelf", expectedProject: null };
  const preview = await call("artifact_set_project", batch);
  assert.equal((preview.structuredContent as { dryRun: boolean }).dryRun, true);
  const lookup = () => call("artifact_list", { kind: ["project"], detail: "summary" });
  assert.match(JSON.stringify((await lookup()).content), /No matches/);
  const result = await call("artifact_set_project", { ...batch, dryRun: false });
  assert.match(JSON.stringify(result.structuredContent), /\/p\/shelf/);
  const discovered = (await lookup()).structuredContent as {
    publications: { memberCount: number; revisions?: string[] }[];
  };
  assert.equal(discovered.publications[0].memberCount, 1);
  assert(!discovered.publications[0].revisions);
  const history = await client.readResource({ uri: "publication://shelf" });
  const doc = JSON.parse((history.contents[0] as { text: string }).text);
  assert.equal(doc.kind, "project");
  assert.equal(doc.revision, 1);
  const updated = await call("artifact_publish", { source, slug: "plan", updateExisting: true });
  const info = updated.structuredContent as { project: { revision: number }; urls: { project: string; preview: string } };
  assert.equal(info.project.revision, 2);
  assert.match(info.urls.project, /\/p\/shelf$/);
  assert.equal(info.urls.preview, info.urls.project + "/plan");
  const member = await client.readResource({ uri: "publication://plan" });
  assert.equal(JSON.parse((member.contents[0] as { text: string }).text).previewUrl, info.urls.preview);
  const compact = await call("artifact_list", { project: "shelf", detail: "summary" });
  assert.match(JSON.stringify(compact.structuredContent), /\/p\/shelf\/plan"/);
  const members = await call("artifact_list", { project: "shelf" });
  assert.match(JSON.stringify(members.structuredContent), /"projectPinned":false/);
  const root = await call("artifact_list", { scope: "shelf" });
  assert.doesNotMatch(JSON.stringify(root.structuredContent), /"slug":"plan"/);
  const stale = await call("artifact_publish", { source, slug: "plan", project: "wrong", updateExisting: true });
  assert.equal(stale.isError, true);
  assert.match(JSON.stringify(stale.content), /PROJECT_MISMATCH/);
  const reject = await call("artifact_delete", { slug: "shelf" });
  assert.equal(reject.isError, true);
  assert.match(JSON.stringify(reject.content), /PROJECT_NOT_EMPTY/);
});

test("text-only agents can page, review moves and reject stale deletions", async (t) => {
  const { client, cleanup } = await connect();
  t.after(async () => { await client.close(); cleanup(); });
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args });
  const text = (result: Awaited<ReturnType<typeof call>>) => (result.content as { text: string }[])[0].text;
  const source = { type: "content", filename: "guide.md", content: "# Guide" };
  const params = { source, slug: "docs-guide", project: "docs", createProjectName: "Docs" };
  const first = await call("artifact_publish", params);
  const id = (first.structuredContent as { artifact: { id: string } }).artifact.id;
  const page = text(await call("artifact_list", { limit: 1, orderBy: "title" }));
  assert.match(page, /cursor="1"/);
  const second = text(await call("artifact_list", { limit: 1, orderBy: "title", cursor: "1" }));
  assert.doesNotMatch(second, /cursor=/);
  assert.match(page + second, /slug=docs-guide/);
  assert.ok((page + second).includes("latestArtifactId=" + id));
  const preview = text(await call("artifact_set_project", {
    slugs: ["docs-guide"], expectedProject: "docs", project: "handbook",
    createProjectName: "Handbook", pinnedSlugs: ["docs-guide"],
  }));
  assert.match(preview, /Preview/);
  assert.match(preview, /Create project handbook/);
  assert.ok(preview.includes("docs-guide · docs → handbook · pinned · " + id));
  const updated = await call("artifact_publish", { ...params, updateExisting: true });
  assert.equal(updated.isError ?? false, false);
  const stale = await call("artifact_delete", { slug: "docs-guide", expectedLatestArtifactId: id });
  assert.equal(stale.isError, true);
  assert.match(text(stale), /changed|STALE_REVISION/);
  assert.match(text(await call("artifact_list", { project: "docs" })), /slug=docs-guide/);
});
