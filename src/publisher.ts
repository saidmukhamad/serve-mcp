import { z } from "zod";
import type { Publisher, Session } from "./types.ts";

export const agent = z.enum(["codex", "claude", "agy"]);
export const model = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/+\[\]-]{0,95}$/, "Expected a model identifier");
export const sessionId = z.string().uuid();
export const publisherInput = z.object({
  agent,
  model: model.optional(),
  localResume: z.boolean().optional().describe("Only set if a client helper will link the returned artifact ID locally"),
}).strict();

interface Signals {
  via: Publisher["via"];
  input?: z.infer<typeof publisherInput>;
  client?: string;
  meta?: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
}

export interface Attribution {
  publisher?: Publisher;
  session?: Session;
}

function detectClient({ via, client, meta }: Signals, env: NodeJS.ProcessEnv) {
  // A stdio server can outlive a conversation. Its initial environment can
  // identify Claude Code, but only per-call metadata can identify the session.
  if (via === "stdio") {
    if (client === "codex-mcp-client") return { name: "codex", id: meta?.threadId } as const;
    if (client === "claude-code" || client === "claude-ai" || env.CLAUDECODE === "1" || env.CLAUDE_CODE_SESSION_ID)
      return { name: "claude" } as const;
  }
  // HTTP requests can be served by another agent's stdio process.
  if (via !== "cli") return;
  const codex = env.CODEX_THREAD_ID || env.CODEX_SESSION_ID;
  const claude = env.CLAUDE_CODE_SESSION_ID || env.CLAUDECODE === "1";
  if (codex && !claude) return { name: "codex", id: codex } as const;
  if (claude && !codex) return { name: "claude", id: env.CLAUDE_CODE_SESSION_ID } as const;
}

export function identifyPublisher(signals: Signals): Attribution {
  const { via, input, meta, env = process.env } = signals;
  if (env.SERVE_MCP_PUBLISHER === "0") return {};
  const detected = detectClient(signals, env);
  const name = input?.agent ?? detected?.name;
  if (!name) return {};

  const publisher: Publisher = {
    agent: name, via,
    source: input ? "input" : via === "cli" ? "env" : detected?.id ? "metadata" : "client",
  };
  if (input?.model) publisher.model = input.model;
  if (input?.localResume) publisher.resumable = true;
  if (env.SERVE_MCP_SAVE_SESSIONS !== "1" || input?.localResume) return { publisher };

  const inferred = detected?.name === name ? detected.id : undefined;
  // Over HTTP only an explicitly labeled, namespaced ID can cross machines.
  const supplied = input && (via === "cli" ? env.SERVE_MCP_SESSION_ID : meta?.["serve-mcp/sessionId"]);
  if (inferred !== undefined && supplied !== undefined && inferred !== supplied) return { publisher };
  const parsed = sessionId.safeParse(supplied ?? inferred);
  if (!parsed.success) return { publisher };
  publisher.resumable = true;
  return { publisher, session: { agent: name, id: parsed.data, cwd: via === "http" ? "" : process.cwd() } };
}
