import path from "node:path";
import { z } from "zod";
import { model, sessionId } from "./publisher.ts";
import type { Publisher, Session } from "./types.ts";

const output = z.object({
  isError: z.boolean().optional(),
  structuredContent: z.object({ artifact: z.object({ id: z.string() }) }).optional(),
  content: z.array(z.object({ text: z.string().optional() })).optional(),
});
const event = z.object({
  cwd: z.string().refine(value => path.isAbsolute(value) && !value.includes("\0")),
  hook_event_name: z.string().optional(),
  tool_name: z.string().optional(),
  session_id: z.string().optional(),
  model: z.string().optional(),
  tool_response: z.unknown(),
  hookEventName: z.string().optional(),
  toolCall: z.object({ name: z.string() }).optional(),
  conversationId: z.string().optional(),
  modelName: z.string().optional(),
  error: z.string().optional(),
  result: z.unknown(),
});

function publishedId(value: unknown) {
  const result = output.safeParse(Array.isArray(value) ? { content: value } : value);
  if (result.success && result.data.isError) return;
  const id = result.success && result.data.structuredContent?.artifact.id;
  if (id) return id;
  const text = typeof value === "string" ? value : result.success ? result.data.content?.[0]?.text : undefined;
  return text?.match(/^Published: [^\n]+\nslug=[a-z0-9-]+ · latestArtifactId=(art_[\w-]{12})(?:\n|$)/)?.[1];
}

// Only read the single publish result. Never look for IDs in arguments, paths,
// transcript files or the latest revision, which may belong to another session.
export function readPublishHook(agent: Publisher["agent"], input: unknown) {
  const parsed = event.safeParse(input);
  if (!parsed.success) return;
  const data = parsed.data;
  const agy = agent === "agy";
  if ((agy ? data.hookEventName : data.hook_event_name) !== "PostToolUse" || data.error) return;
  const name = agy ? data.toolCall?.name : data.tool_name;
  if (!name || !/^mcp_{1,2}serve[-_]mcp_{1,2}artifact_publish$/.test(name)) return;
  const id = publishedId(agy ? data.result : data.tool_response);
  const session = sessionId.safeParse(agy ? data.conversationId : data.session_id);
  if (!id || !/^art_[\w-]{12}$/.test(id) || !session.success) return;
  const reported = model.safeParse(agy ? data.modelName : data.model);
  const local: Session = { agent, id: session.data, cwd: data.cwd };
  return { id, session: local, model: reported.success ? reported.data : undefined };
}
