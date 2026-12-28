import fs from "node:fs";
import { agent, sessionId } from "./publisher.ts";
import { readPublishHook } from "./session-hook.ts";
import { Registry } from "./registry.ts";
import type { Session } from "./types.ts";

const artifactId = /^art_[A-Za-z0-9_-]{12}$/;

export function resumeCommand(session: Session) {
  const id = sessionId.parse(session.id);
  switch (agent.parse(session.agent)) {
    case "codex": return "codex resume " + id;
    case "claude": return "claude --resume " + id;
    case "agy": return "agy --conversation " + id;
  }
}

export function sessionCommand(args: string[], dataDir: string) {
  const [action, value, arg, name] = args;
  if (action === "hook" && args.length === 2) {
    let input: unknown;
    try { input = JSON.parse(fs.readFileSync(0, "utf8")); }
    catch { throw new Error("Expected a JSON hook event on stdin"); }
    const hook = readPublishHook(agent.parse(value), input);
    if (hook && process.env.SERVE_MCP_PUBLISHER !== "0" && process.env.SERVE_MCP_SAVE_SESSIONS === "1") {
      const registry = new Registry(dataDir);
      try { registry.recordPublishHook(hook.id, hook.session, hook.model); }
      finally { registry.close(); }
    }
    console.log("{}");
    return;
  }
  const id = value;
  const link = action === "link" && args.length === 4 && arg === "--agent";
  if (!id || !artifactId.test(id) || !(link || (args.length === 2 && (action === "forget" || action === "show")))) {
    throw new Error("Expected resume <artifact-id> or session hook <agent>|link <artifact-id> --agent <name>|forget <artifact-id>");
  }
  const registry = new Registry(dataDir);
  let session;
  try {
    if (link) {
      const parsed = sessionId.safeParse(process.env.SERVE_MCP_SESSION_ID);
      if (!parsed.success) throw new Error("Set SERVE_MCP_SESSION_ID to the local session UUID");
      const client = agent.parse(name);
      const artifact = registry.getArtifact(id);
      const publisher = artifact?.context.publisher;
      if (artifact && (!publisher?.resumable || publisher.agent !== client))
        throw new Error("Expected a matching publish with publisher.localResume enabled");
      if (registry.getSession(id)) throw new Error("A session is already recorded for this revision");
      registry.linkSession(id, { agent: client, id: parsed.data, cwd: process.cwd() });
      return;
    }
    if (action === "forget") {
      console.log(registry.forgetSession(id) ? "Forgot local session" : "No local session recorded");
      return;
    }
    session = registry.getSession(id);
  } finally { registry.close(); }
  if (!session) throw new Error("No local session recorded for this revision");
  console.log(resumeCommand(session));
}
