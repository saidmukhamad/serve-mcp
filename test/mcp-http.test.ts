import { test } from "node:test";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { startHttp } from "../src/http.ts";
import { makeDeps } from "./helpers.ts";

test("MCP over HTTP: remote client publishes and reads via /mcp", async () => {
  const deps = makeDeps({ ephemeral: true });
  const started = await startHttp(deps);
  assert.ok(started);

  const transport = new StreamableHTTPClientTransport(new URL(`${started.baseUrl}/mcp`));
  const client = new Client({ name: "remote-agent", version: "0" });
  await client.connect(transport);

  const skill = (await client.listResources()).resources.find(r => r.uri === "skill://publish-artifact")!;
  const guide = await client.readResource({ uri: skill.uri });
  assert.equal(guide.contents[0].mimeType, "text/markdown");
  assert.ok("text" in guide.contents[0]);
  assert.equal(guide.contents[0].text, fs.readFileSync(new URL("../skills/publish-artifact/SKILL.md", import.meta.url), "utf8"));

  const tools = await client.listTools();
  assert.deepEqual(
    tools.tools.map((t) => t.name).sort(),
    ["artifact_delete", "artifact_list", "artifact_publish", "artifact_set_project"]
  );

  const threadId = randomUUID();
  const pub = await client.callTool({
    _meta: { threadId, "serve-mcp/sessionId": threadId },
    name: "artifact_publish",
    arguments: {
      source: { type: "content", filename: "remote.md", content: "# Published over HTTP" },
      title: "Remote note",
      publisher: { agent: "agy", model: "example", localResume: true },
      slug: "remote-note",
    },
  });
  assert.equal(pub.isError ?? false, false);
  const text = (pub.content as { text?: string }[])[0]!.text!;
  assert.match(text, /Published: http:\/\/127\.0\.0\.1:\d+\/p\/remote-note/);

  const artifact = (pub.structuredContent as { artifact: { id: string } }).artifact;
  assert.equal(deps.registry.getSession(artifact.id), undefined);
  assert.ok(!JSON.stringify(pub).includes(threadId));
  const invalid = await client.callTool({
    name: "artifact_publish",
    arguments: { source: { type: "content", content: "x" }, publisher: { agent: "agy", sessionId: threadId } },
  });
  assert.equal(invalid.isError, true);

  const preview = await fetch(`${started.baseUrl}/p/remote-note`);
  assert.equal(preview.status, 200);
  const html = await preview.text();
  assert.ok(html.includes("<b>Antigravity</b>"));
  assert.ok(html.includes('class="model" title="example">example</span>'));
  assert.ok(!html.includes('id="copy-session"'));

  const read = await client.readResource({ uri: "publication://remote-note" });
  const doc = JSON.parse((read.contents[0] as { text: string }).text);
  assert.equal(doc.slug, "remote-note");

  const list = await client.callTool({ name: "artifact_list", arguments: {} });
  assert.match((list.content as { text: string }[])[0]!.text, /Remote note/);

  await client.close();
  started.server.close();
  deps.cleanup();
});
