# serve-mcp reference

[Quickstart](../README.md#quickstart) · [Services](#services) · [Config](#config) · [Projects](#projects) · [Publisher sessions](#publisher-sessions) · [MCP](#mcp-tools) · [HTTP](#http-routes) · [Development](#development)

## Installation and updates

Use the same installation for the CLI, background service and agent clients when possible. Run `serve-mcp version` to check the CLI. Run `serve-mcp status` to find the running shelf, then open `/healthz` at that address to check the server's version.

| Installation | How to update |
| --- | --- |
| Global npm | [Upgrade the CLI](../README.md#upgrading). It checks the active `npm root -g`, skips downgrades and verifies the installed version. |
| npx | Configure the client to launch `npx -y @saidmukhamad/serve-mcp@latest mcp` and reconnect. |
| Checkout, npm link or local dependency | Update the checkout or dependency with Git or your package manager. `upgrade --check` also works here. |

Reconnect stdio clients after updating. If a client cannot find `serve-mcp`, use the absolute path to the executable in its config.

### Publishing skill

Agents can read `skill://publish-artifact` directly over MCP. For a local copy of the [skill](../skills/publish-artifact/SKILL.md), run this after installing or upgrading globally. For Codex, change the destination to `$HOME/.codex/skills/publish-artifact`.

```bash
dest="$HOME/.claude/skills/publish-artifact"
mkdir -p "$dest"
cp "$(npm root -g)/@saidmukhamad/serve-mcp/skills/publish-artifact/SKILL.md" "$dest/"
```

## Services

| Mode | Lifetime |
| --- | --- |
| MCP session | The first session starts the HTTP shelf. When it exits, a new session can start another shelf. |
| `serve-mcp serve` | Runs in the foreground until stopped. |
| [Background service](../README.md#the-permanent-setup) | Starts at login and restarts after a crash. |

By default the shelf selects an available port and records its URL and process ID in `<dataDir>/server.json`. Clients sharing that data directory discover the running shelf. Set a fixed port before starting the shelf to keep URLs stable across restarts.

Use `serve-mcp service` with `install`, `start`, `stop`, `restart`, `status`, `logs` or `uninstall`. The service records the runtime and CLI paths at installation. If either path changes, rerun `serve-mcp service install` from the intended copy. For an in-place update, use `serve-mcp service restart`.

| Platform | Service | Logs |
| --- | --- | --- |
| macOS | launchd agent `io.github.saidmukhamad.serve-mcp` | `<dataDir>/serve.log` |
| Linux | systemd user unit `serve-mcp` | `journalctl --user -u serve-mcp` |
| Windows | Task Scheduler task `serve-mcp` | `<dataDir>/serve.log` |

On Linux, `loginctl enable-linger "$USER"` keeps the service running after logout. If WSL lacks user services, run `serve-mcp serve` in tmux.

## Config

Run `serve-mcp config` to inspect settings or `serve-mcp config <key> <value>` to change one. An empty value clears it. Flags override environment variables, which override `<dataDir>/config.json`.

| Setting | Environment variable | Default |
| --- | --- | --- |
| Data directory | `SERVE_MCP_DATA_DIR` | `~/.local/share/serve-mcp` |
| `host` | `SERVE_MCP_HOST` | `127.0.0.1` |
| `port` | `SERVE_MCP_PORT` | Available port |
| `baseUrl` | `SERVE_MCP_BASE_URL` | Detected URL |
| `stripScripts` | `SERVE_MCP_STRIP_SCRIPTS` | `false` |
| `allowedRoots` | `SERVE_MCP_ALLOWED_ROOTS` | All readable paths |

Set `allowedRoots` as a JSON array in the file or a colon-separated list in the environment. The other four file settings support the CLI. Both `serve` and `mcp` accept `--host` and `--port`.

After a change, `serve-mcp restart` (alias `apply`) restarts an installed service. For a foreground or session-owned shelf it stops the process. Rerun the foreground command or start a new MCP session.

### Network access

The shelf has **no authentication**. Anyone who can reach it can use the preview, MCP and management endpoints. Keep it on localhost unless you can restrict access to trusted peers. Restrict publishable paths with `allowedRoots`.

`serve-mcp config host 0.0.0.0` binds all IPv4 interfaces. The advertised address prefers a resolvable MagicDNS name, then a Tailscale IP, then a LAN address. Use `baseUrl` to override the advertised URL.

## Projects

A project has a slug, date, revision history and one row on the shelf. It can contain ordinary publications only. Global search includes members. To group existing publications, preview the change first.

```bash
serve-mcp list --kind project
serve-mcp project report monitor --project study --create-project Study --pin monitor
serve-mcp project report monitor --project study --create-project Study --pin monitor --apply
serve-mcp list --project study
serve-mcp project report --detach --from study --apply
```

Each project revision records member IDs, revision IDs and pins. **Raw** returns its JSON manifest. A move updates both projects. Deleted members appear as unavailable in older views.

For `study-results` in `study`, the preview path is `/p/study/results`. Reserved or colliding segments use `~` and the full slug, with the publication ID appended if needed. Use the URL the server returns. Old paths redirect after moves. Deleting a member reserves its nested paths and returns 404.

### Upgrading an existing shelf

For shelves created before project support, pause writers and back up the registry using SQLite's backup API. Save the artifact directory with its symlinks intact. The first upgraded process migrates schema 0, 1 or 2 to 3 in one transaction. Existing publications stay ungrouped. Existing aliases and revision IDs survive. Previously deleted aliases cannot be recovered.

To downgrade, preserve any newer publications first, then restore the matching registry and artifact backup together.

## Publisher sessions

Select a revision and open **⋯ → Preview details**. The client and reported model identify who published that revision. Live file edits do not change this record. Full metadata includes `context.publisher` with the transport and source. Summary lists omit it. Set `SERVE_MCP_PUBLISHER=0` on publishing processes to disable attribution, or use `--no-publisher` once.

### Show the session ID and copy the resume command

Both storage and preview display are off by default. To enable them, start the shelf and publish from an agent shell using the same data directory.

```bash
# On the shelf machine
SERVE_MCP_SHOW_SESSION_IDS=1 serve-mcp serve

# In the publishing CLI or stdio server environment
SERVE_MCP_SAVE_SESSIONS=1 serve-mcp ./report.md --snapshot
```

**Anyone who can open the preview can read and copy the full session ID when display is enabled.** Use this on a trusted shelf. Restart the shelf after changing display settings and reconnect stdio clients after changing their environment.

The last row shows the session ID when available. Its copy icon copies the full command for the publishing client, including the complete ID, even when the displayed ID is shortened. See the [mobile](session-id-mobile.png) and [dark mode](session-id-dark.png) examples.

![Preview details with Frame and Raw links, publication details and a copy icon beside the session ID](session-id.png)

The CLI reads `CODEX_THREAD_ID` (fallback `CODEX_SESSION_ID`) and `CLAUDE_CODE_SESSION_ID`. Mixed client signals disable inference. With `--agent codex|claude|agy`, a wrapper can set `SERVE_MCP_SESSION_ID` to an exact UUID. Conflicting wrapper and inferred IDs disable the link. Leave out `--model` if the executing model is unknown.

Paste the copied command in the original workspace. Depending on the client, it runs `codex resume <id>`, `claude --resume <id>` or `agy --conversation <id>`. If preview display is off, `serve-mcp resume <artifact-id>` prints the command locally.

Run `serve-mcp session forget <artifact-id>` to remove a saved ID. Deleting a publication clears its local links. IDs and working directories are plain text in a separate SQLite table. Keep the data directory and backups outside publishable roots. The session ID is excluded from shelf cards, project lists, URLs, resources and API results. Publisher labels are self-reported.

### MCP clients and hooks

For stdio Codex, the server recognizes `codex-mcp-client` and reads the current call's `_meta.threadId`. Other stdio integrations can send `_meta["serve-mcp/sessionId"]` with a known `publisher.agent`. The server ignores inherited session IDs because a client may change conversations without restarting the server.

For local stdio, an optional [Codex](https://learn.chatgpt.com/docs/hooks), [Claude Code](https://code.claude.com/docs/en/hooks) or [Antigravity](https://antigravity.google/docs/hooks/) **PostToolUse** command hook can fill in the current model, session and workspace after a successful publish. Use the same data directory and opt in on the hook process too. For example, add this entry to the client's PostToolUse list for Claude Code.

```json
{
  "matcher": "^mcp__serve[-_]mcp__artifact_publish$",
  "hooks": [
    { "type": "command", "command": "SERVE_MCP_SAVE_SESSIONS=1 serve-mcp session hook claude" }
  ]
}
```

Use `session hook codex` or `session hook agy` with the corresponding native event. The hook accepts direct tool names such as `mcp__serve_mcp__artifact_publish` and `mcp_serve-mcp_artifact_publish`. Generic proxy tool names and custom server aliases are unsupported. It reads a structured artifact ID or the first publish receipt from stdin, ignores mismatched sessions, and updates only that revision. Missing per-call models stay unknown unless supplied explicitly. A client that wraps results differently can use explicit fields instead.

### Remote MCP

HTTP never inherits the server's agent or session. A client can include a public publisher label in `artifact_publish`.

```json
{
  "source": { "type": "content", "filename": "notes.md", "content": "# Notes" },
  "publisher": { "agent": "agy", "model": "gemini-3.6-flash-medium", "localResume": true }
}
```

To show a remote ID in Preview details, omit `localResume` and explicitly send the UUID in `_meta["serve-mcp/sessionId"]` alongside a known `publisher.agent`. The shelf process needs both environment settings above. The generic `threadId` and the HTTP server’s own session are ignored.

Use `localResume: true` only with a client wrapper that will save the link. On success, the wrapper runs the following on the publishing machine, using `structuredContent.artifact.id` and its own local UUID.

```bash
SERVE_MCP_SESSION_ID="$CONVERSATION_ID" serve-mcp session link "$ARTIFACT_ID" --agent agy
```

This explicit command saves a local link even when automatic retention is off. Keep raw IDs out of tool arguments. A remote shelf cannot check or remove a link on another machine. Use `session forget` on that machine when done.

## MCP tools

See the [publishing skill](../skills/publish-artifact/SKILL.md) for example requests. Before grouping items, check that the client exposes `artifact_set_project` and the `project` input on `artifact_publish`. Older sessions may silently ignore unknown inputs.

| Tool | Usage |
| --- | --- |
| `artifact_publish` | Send a path, folder or inline content. Reuse the global slug with `updateExisting: true` and the reviewed `expectedLatestArtifactId` to add a revision. Share `urls.preview` or `urls.project`. |
| `artifact_list` | Filter by `query`, `tags`, `kind` or `project`. Use `scope: "shelf"` for top-level items or `detail: "summary"` to omit history and provenance. Pass `nextCursor` as `cursor` to continue. |
| `artifact_set_project` | Preview moves, pins or detaches. Apply with `dryRun: false`. Use `expectedProject` and `expectedArtifacts` to guard the batch. |
| `artifact_delete` | Permanently remove a slug and its revisions. Supply `expectedLatestArtifactId` to reject stale deletes. Detach project members first. |

Publishing returns a preview URL, raw URL, MCP resource link and structured artifact and publication metadata. Paths resolve on the server machine. Inline content is always stored. Use `live: false` for snapshots of paths and folders. Editing a live source alone adds no revision.

### Resources

| URI for `resources/read` | Result |
| --- | --- |
| `skill://publish-artifact` | Bundled agent guide |
| `registry://publications` | Full JSON registry |
| `publication://<slug>` | Metadata, project, preview URL and revision IDs |
| `artifact://<id>` | Revision source or project manifest |

The first two appear in `resources/list`. The others appear in `resources/templates/list`.

## Rendering and safety

HTML and static folders run scripts in a sandboxed iframe without `allow-same-origin`. Block scripts with `stripScripts` or set `renderer.options.allowScripts` to `false` for a publication. Folder assets allow credential-free reads from the iframe's opaque `null` origin. Shelf APIs do not grant this access.

[Markdown previews](preview-markdown.png) and MDX use [Sätteri](https://satteri.bruits.org) with nonce-gated Mermaid diagrams. JSON is formatted and CSV renders as a table. The shelf displays source directory and Git provenance when available.

Open **⋯ → Frame** to view the rendered revision in the same tab without the shelf toolbar. The link follows the current folder path, query and fragment. **Raw** opens the revision source. For HTML this displays the markup as plain text.

Folders use `index.html`, `index.md` or `README.md`, or a specified `entrypoint`. Other directories show a listing. **Copy URL** preserves the current path, query and fragment. Add `?raw` to download a file. Static assets and raw downloads support single HTTP byte ranges for video seeking.

## HTTP routes

| Request | Result |
| --- | --- |
| `GET /` | Shelf and search |
| `GET /healthz` | Running version and features |
| `/mcp` | Streamable HTTP MCP endpoint |
| `GET /p/:slug` | Project or standalone publication, redirects for members |
| `GET /p/:project/:member` | Project member |
| `GET /frame/:artifactId` | Rendered revision without the toolbar |
| `GET /frame/:artifactId/<path>` | Rendered page or asset inside a folder revision |
| `GET /raw/:artifactId` | Revision source |
| `GET /meta/:artifactId` | Revision metadata |
| `GET /api/publications` | JSON list with `q`, `tag`, `kind`, `project`, `scope`, `detail`, `cursor` and `limit` |
| `PUT /api/publications/:slug/project` | JSON assignment, applies unless `dryRun` is true |
| `DELETE /api/publications/:slug` | Delete a publication and all revisions |

Append `/r/:artifactId` to a preview URL to select a revision. For folders, append `/f/<path>` after the preview or revision path.

For deletion, read `id` and `latestArtifactId` from the list and send `If-Match: "<id>:<latestArtifactId>"` including the quotes. A missing precondition returns 428. A stale one returns 412. Refresh and review before retrying.

## Development

Use the Bun version in `package.json` and Node.js 22.18+ or 24 for the TypeScript tests.

```bash
bun ci
bun run start       # HTTP shelf
bun run mcp         # MCP over stdio
bun run test        # Typecheck and run Bun tests
bun run test:node   # Run the same suite under Node
bun run build       # Compile into dist/
```

See the [release process](releasing.md) for npm and GitHub Releases.
