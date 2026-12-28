import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { runInNewContext } from "node:vm";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "../src/mcp.ts";
import { createApp } from "../src/http.ts";
import { identifyPublisher } from "../src/publisher.ts";
import { readPublishHook } from "../src/session-hook.ts";
import { resumeCommand } from "../src/session.ts";
import { COPY_URL_SCRIPT } from "../src/ui.ts";
import { makeDeps } from "./helpers.ts";

const enabled = { SERVE_MCP_SAVE_SESSIONS: "1" };
const first = randomUUID();
const second = randomUUID();

test("publisher attribution is optional, per transport and independent of session retention", () => {
  const cli = (env: NodeJS.ProcessEnv) => identifyPublisher({ via: "cli", env });
  assert.deepEqual(cli({}), {});
  const env = { CODEX_THREAD_ID: first, CODEX_SESSION_ID: second };
  assert.deepEqual(cli(env), { publisher: { agent: "codex", via: "cli", source: "env" } });
  assert.equal(cli({ ...env, ...enabled }).session?.id, first);
  assert.deepEqual(cli({ ...env, ...enabled, SERVE_MCP_PUBLISHER: "0" }), {});
  assert.deepEqual(cli({ ...env, CLAUDECODE: "1" }), {});
  assert.equal(cli({ ...enabled, CLAUDE_CODE_SESSION_ID: second }).session?.id, second);
  assert.equal(cli({ ...enabled, CODEX_THREAD_ID: "not-an-id" }).session, undefined);
  const stdio = { via: "stdio" as const, client: "codex-mcp-client", meta: { threadId: first }, env: { ...enabled, ...env } };
  assert.equal(identifyPublisher(stdio).session?.id, first);
  assert.equal(identifyPublisher({ ...stdio, meta: { threadId: second } }).session?.id, second);
  assert.equal(identifyPublisher({ ...stdio, meta: {} }).session, undefined);
  assert.deepEqual(identifyPublisher({ ...stdio, via: "http" }), {});
  assert.equal(identifyPublisher({ ...stdio, client: "other" }).publisher, undefined);
  assert.equal(identifyPublisher({
    ...stdio, client: "claude-code", env: { ...enabled, CLAUDE_CODE_SESSION_ID: second },
  }).session, undefined);
  assert.equal(identifyPublisher({
    ...stdio, input: { agent: "codex" }, meta: { threadId: first, "serve-mcp/sessionId": second },
  }).session, undefined);
  assert.equal(identifyPublisher({
    ...stdio, client: "other", input: { agent: "agy" }, meta: { "serve-mcp/sessionId": first },
  }).session?.id, first);
});

test("HTTP accepts only explicit per-call session IDs with a named publisher and retention enabled", () => {
  const request = {
    via: "http" as const, input: { agent: "agy" as const }, env: { ...enabled, CODEX_THREAD_ID: first },
    meta: { threadId: first, "serve-mcp/sessionId": second },
  };
  assert.equal(identifyPublisher(request).session?.id, second);
  assert.equal(identifyPublisher({ ...request, input: undefined }).session, undefined);
  assert.equal(identifyPublisher({ ...request, env: {} }).session, undefined);
  assert.equal(identifyPublisher({ ...request, meta: { threadId: first } }).session, undefined);
  assert.equal(identifyPublisher({ ...request, input: { ...request.input, localResume: true } }).session, undefined);
});

test("local resume commands require valid session IDs", () => {
  const session = { id: first, cwd: "/tmp" };
  assert.equal(resumeCommand({ ...session, agent: "codex" }), "codex resume " + first);
  assert.equal(resumeCommand({ ...session, agent: "claude" }), "claude --resume " + first);
  assert.equal(resumeCommand({ ...session, agent: "agy" }), "agy --conversation " + first);
  assert.throws(() => resumeCommand({ ...session, agent: "codex", id: "--last" }));
});

test("copying the session writes the resume command while the displayed ID stays unchanged", async () => {
  const handlers = new Map<string, (event: unknown) => Promise<void>>();
  const command = "agy --conversation " + first;
  const icon = {};
  let reset!: () => void;
  let restored: unknown;
  const button = {
    dataset: { command }, textContent: "", firstElementChild: icon,
    replaceChildren(child: unknown) { restored = child; },
    addEventListener: (name: string, handler: (event: unknown) => Promise<void>) => handlers.set(name, handler),
  };
  const label = { textContent: first };
  const elements = { "copy-session": button, "session-id": label, "copy-url": { addEventListener() {} } };
  let copied = "";
  runInNewContext(COPY_URL_SCRIPT, {
    document: { getElementById: (id: keyof typeof elements) => elements[id] },
    navigator: { clipboard: { writeText: async (value: string) => { copied = value; } } },
    setTimeout(callback: () => void) { reset = callback; },
  });
  await handlers.get("click")!({ currentTarget: button });
  assert.equal(copied, command);
  assert.equal(label.textContent, first);
  assert.equal(button.textContent, "✓");
  reset();
  assert.equal(restored, icon);
});

test("CLI links stay private by default and opt-in previews only expose the selected ID", async t => {
  const deps = makeDeps();
  t.after(deps.cleanup);
  const { registry, dataDir } = deps;
  deps.config.showSessionIds = false;
  const app = createApp(deps);
  const file = path.join(dataDir, "release.md");
  fs.writeFileSync(file, "# release");
  function run(args: string[], extra: NodeJS.ProcessEnv = {}, status = 0) {
    const result = spawnSync(process.execPath, ["bin/serve-mcp.ts", ...args], {
      env: { PATH: process.env.PATH, ...enabled, SERVE_MCP_DATA_DIR: dataDir, ...extra }, encoding: "utf8",
    });
    assert.equal(result.status, status, result.stderr);
    return result.stdout.trim();
  }

  run([file, "--slug", "release"], { CODEX_THREAD_ID: first });
  const a = registry.getPublication("release")!.latestArtifactId;
  run(["publish", file, "--update", "--slug", "release", "--agent", "claude", "--model", "example-model"],
    { CLAUDE_CODE_SESSION_ID: second });
  const b = registry.getPublication("release")!.latestArtifactId;
  assert.equal(run(["resume", a]), "codex resume " + first);
  assert.equal(run(["resume", b]), "claude --resume " + second);
  for (const url of ["/", "/p/release", "/p/release/r/" + a, "/api/publications", "/meta/" + a, "/api/artifacts/" + b]) {
    const res = await app.request(url);
    assert.equal(res.status, 200);
    const body = await res.text();
    assert.ok(!body.includes(first) && !body.includes(second));
    assert.doesNotMatch(body, /id="copy-session"|Open session|serve-mcp:\/\//);
    if (url === "/") assert.ok(body.includes("Claude Code · example-model"));
    if (url === "/p/release") {
      assert.ok(body.includes("<b>Claude Code</b>"));
      assert.ok(body.includes('class="model" title="example-model">example-model</span>'));
    }
  }
  deps.config.showSessionIds = true;
  for (const [url, id, other] of [["/p/release", second, first], ["/p/release/r/" + a, first, second]] as const) {
    const preview = await app.request(url);
    assert.equal(preview.headers.get("Cache-Control"), "no-store");
    const html = await preview.text();
    assert.ok(html.includes(">" + id + "</code>"));
    assert.ok(!html.includes(other));
    const selected = id === first ? a : b;
    assert.ok(html.includes(`id="frame-link" href="/frame/${selected}"`));
    assert.ok(html.includes(`href="/raw/${selected}"`));
    assert.match(html, /aria-label="Copy resume command"/);
    const command = html.match(/id="copy-session" data-command="([^"]+)"/)?.[1];
    assert.equal(command, (id === first ? "codex resume " : "claude --resume ") + id);
    assert.doesNotMatch(html, /Open session|serve-mcp resume|<dialog/);
  }
  for (const url of ["/", "/api/publications", "/meta/" + a, "/api/artifacts/" + b, "/raw/" + a]) {
    const body = await (await app.request(url)).text();
    assert.ok(!body.includes(first) && !body.includes(second));
  }
  assert.doesNotMatch(await (await app.request("/api/publications?detail=summary")).text(), /publisher|example-model/);
  run(["session", "forget", a]);
  assert.equal(registry.getSession(a), undefined);
  assert.doesNotMatch(await (await app.request("/p/release/r/" + a)).text(), /id="copy-session"/);
  registry.deletePublication("release");
  assert.equal(registry.getSession(b), undefined);
  run(["resume", b], {}, 1);

  const remote = "art_0123456789_-";
  run(["session", "link", remote, "--agent", "agy"], { SERVE_MCP_SESSION_ID: second });
  assert.equal(run(["resume", remote]), "agy --conversation " + second);
  run(["session", "link", remote, "--agent", "agy"], { SERVE_MCP_SESSION_ID: first }, 1);
  assert.equal(registry.getSession(remote)?.id, second);
});

test("stdio publishes get per-request metadata and project member labels without leaking private IDs", async t => {
  const deps = makeDeps();
  const client = new Client({ name: "codex-mcp-client", version: "0" });
  const original = process.env.SERVE_MCP_SAVE_SESSIONS;
  process.env.SERVE_MCP_SAVE_SESSIONS = "1";
  t.after(async () => {
    if (original === undefined) delete process.env.SERVE_MCP_SAVE_SESSIONS;
    else process.env.SERVE_MCP_SAVE_SESSIONS = original;
    await client.close();
    deps.cleanup();
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(a), createMcpServer(deps, "stdio").connect(b)]);
  const source = { type: "content", content: "# Hi", filename: "test.md" };
  const results = await Promise.all([first, second].map((threadId, i) => client.callTool({
    name: "artifact_publish", _meta: { threadId },
    arguments: { source, slug: "note-" + i, project: "notes", createProjectName: "Notes" },
  })));
  const app = createApp(deps);
  const project = await (await app.request("/p/notes")).text();
  for (const [i, result] of results.entries()) {
    assert.ok(!result.isError, JSON.stringify(result.content));
    const { artifact } = result.structuredContent as { artifact: { id: string } };
    assert.equal(deps.registry.getSession(artifact.id)?.id, [first, second][i]);
    assert.match(project, /class="prov">Codex<\/div>/);
  }
  const list = await client.callTool({ name: "artifact_list", arguments: {} });
  const resource = await client.readResource({ uri: "registry://publications" });
  const payload = JSON.stringify([results, project, list, resource]);
  assert.ok(!payload.includes(first) && !payload.includes(second));
});

test("post-publish hooks enrich only the matching revision, ignoring failed calls and conflicting sessions", t => {
  const { registry, store, cleanup } = makeDeps();
  t.after(cleanup);
  const publish = () => registry.publish({
    sourceType: "content", ingested: store.ingest({ type: "content", content: "x", filename: "x.md" }),
    slug: "notes", updateExisting: true,
  }).artifact.id;
  const id = publish();
  const newer = publish();
  const text = "Published: http://localhost/p/notes\nslug=notes · latestArtifactId=" + id;
  const event = {
    cwd: process.cwd(), hookEventName: "PostToolUse", toolCall: { name: "mcp_serve-mcp_artifact_publish" },
    result: text, conversationId: first, modelName: "gemini-3.6-flash-medium",
  };
  assert.equal(readPublishHook("agy", { ...event, error: "failed" }), undefined);
  assert.equal(readPublishHook("agy", { ...event, toolCall: { name: "other" } }), undefined);
  const hook = readPublishHook("agy", event)!;
  registry.recordPublishHook(hook.id, hook.session, hook.model);
  registry.recordPublishHook(id, { ...hook.session, id: second }, "wrong");
  assert.equal(registry.getSession(id)?.id, first);
  assert.equal(registry.getArtifact(id)?.context.publisher?.model, event.modelName);
  assert.equal(registry.getSession(newer), undefined);
  assert.equal(registry.getPublication("notes")?.revision, 2);
  const common = {
    cwd: process.cwd(), hook_event_name: "PostToolUse", session_id: second,
    tool_name: "mcp__serve_mcp__artifact_publish",
  };
  assert.equal(readPublishHook("claude", { ...common, tool_response: { content: [{ text }] } })?.id, id);
  assert.equal(readPublishHook("codex", {
    ...common, tool_response: { structuredContent: { artifact: { id: newer } } },
  })?.id, newer);
});
