# serve-mcp

A local, MCP-controlled **artifact shelf**. Your AI agents publish the HTML, Markdown, folders, CSV, and JSON they generate; you get stable, safely-rendered browser URLs to look at them. Built for a machine running several agents at once: each agent gets its own MCP process, and they all publish to one shared shelf.

![The shelf gallery — cards with git provenance, tags, and a per-item menu](https://raw.githubusercontent.com/saidmukhamad/serve-mcp/main/docs/gallery.png)

## Quickstart

```bash
npm install -g @saidmukhamad/serve-mcp
```

Add it to whatever agents you run — they all publish into the **same shelf** (the first process starts the HTTP server, the rest find it):

```bash
# Claude Code
claude mcp add serve-mcp -- npx -y @saidmukhamad/serve-mcp mcp

# Codex
codex mcp add serve-mcp -- npx -y @saidmukhamad/serve-mcp mcp

# Gemini CLI
gemini mcp add serve-mcp npx -y @saidmukhamad/serve-mcp mcp
```

Anything else that speaks MCP (Cursor, Windsurf, ...) — the usual `mcpServers` block:

```json
{
  "mcpServers": {
    "serve-mcp": { "command": "npx", "args": ["-y", "@saidmukhamad/serve-mcp", "mcp"] }
  }
}
```

That's it. Ask any agent to publish something and open the URL it returns — one gallery for everything, whoever made it.

### The permanent setup

One always-on server that every agent and human on the machine works against:

```bash
serve-mcp config host 0.0.0.0    # reachable over your tailnet/LAN (skip for localhost-only)
serve-mcp config port 7331       # fixed port, stable URLs
serve-mcp service install        # launchd / systemd --user / Task Scheduler
loginctl enable-linger $USER     # Linux only: keep it alive after you log out
```

Without this the shelf still works — it just lives and dies with your MCP sessions (details in [Lifecycle](#lifecycle-who-keeps-the-shelf-alive)).

### Upgrading

For a global npm installation, run these commands on the shelf machine.

```bash
serve-mcp upgrade --check   # compare the installed version with npm latest
serve-mcp upgrade           # install and verify a newer stable release
```

**Upgrading from 0.0.14 or earlier?** Run `npm install -g @saidmukhamad/serve-mcp@latest` once. The `upgrade` command is available starting with 0.0.15.

The check also works from a checkout. An upgrade only replaces the CLI under the active `npm root -g`. It skips downgrades and leaves running processes and shelf data alone.

- If the service uses this installation, run `serve-mcp service restart`. If you run `serve-mcp serve` manually, stop and start it again.
- Reconnect MCP clients. For clients using npx, use `npx -y @saidmukhamad/serve-mcp@latest mcp`. Refresh any [copied skill](#agent-instructions-and-publishing-skill) separately.
- For a linked checkout or local dependency, update that copy using Git or the project's package manager.

### Agent instructions and publishing skill

The server gives agents short instructions at connection time. For complete examples, read **`skill://publish-artifact`** through MCP. The npm package includes the same [publishing skill](skills/publish-artifact/SKILL.md) that the server returns. Clients with resource support can read it without installing a local copy.

To install the matching version as a local skill in Claude Code, run the following after a global npm install. For Codex, use `$HOME/.codex/skills/publish-artifact` as the destination.

```bash
dest="$HOME/.claude/skills/publish-artifact"
mkdir -p "$dest"
cp "$(npm root -g)/@saidmukhamad/serve-mcp/skills/publish-artifact/SKILL.md" "$dest/"
```

Reconnect after upgrading. Check for `artifact_set_project` and the `project` input on `artifact_publish` before publishing a grouped item. A stale connection can silently ignore newer inputs. If the client only exposes tools, use their descriptions and the workflow below.

## How it works

```txt
MCP = control plane        (artifact_publish, artifact_list, artifact_set_project, resources)
HTTP = human preview plane (gallery, /p/:slug, sandboxed previews)
Registry = SQLite          (stable publications -> revisions)
Store = live | snapshot    (path/folder serve live by default; live:false freezes a copy)
```

## Projects

A project is a regular publication with its own `/p/<slug>`, date and revision history. Use **⋯ → Add to project…** on a shelf card. Pick an existing project or type a new name. The home page shows each project once alongside standalone publications. Global search still finds individual members directly.

Open the project to search its members, filter file types or pin results with **⋯**. Publishing a member advances its project once and moves the project up in Recent. Moving a member updates both projects and keeps the original member URL and revision history. A project can contain ordinary publications only.

Members open under `/p/<project>/<member>`. For example, `study-report` in `study` opens at `/p/study/report`. Share the returned preview URL and use the original global slug for API calls. Old flat links and former project paths redirect to the current address, even after the old project is deleted.

Schema 3 keys each nested path by project slug and URL segment. A repeated project prefix is dropped from the member slug. A collision or reserved name (`r` or `f`) uses `~` followed by the full slug, with the publication ID appended if necessary. Deleting the member reserves its nested paths, which return 404. The upgrade preserves existing aliases and revision IDs. It cannot recover aliases already deleted by an older build.

Each project revision stores a JSON manifest with the member IDs, revision IDs and pins at that time. The Raw link returns this manifest. Live links continue to read their sources, and editing a live file on disk does not add a revision. Publish a snapshot when the exact contents should survive later changes. Deleted members appear as unavailable in older project views.

### Upgrading an existing shelf

Pause writers. Back up the registry using SQLite's backup API and save the artifact directory with its symlinks intact. Restart the service and reconnect stdio clients with the updated package. The first upgraded process migrates schema 0, 1 or 2 to 3 in one transaction. Existing publications stay where they are until you assign them explicitly. Restore the matching registry and artifact backup together if you need to downgrade. Preserve any subsequent publications first.

## The tools

For a member at `/p/study/report`, share the URL returned by the server and keep the global slug `study-report` for writes.

| Intent | MCP call |
|---|---|
| Find a member | `artifact_list` with `{"project":"study","query":"report","detail":"summary"}` |
| Publish the first member | `artifact_publish` with a source, `slug`, `project` and `createProjectName` when creating the project |
| Revise the same item | `artifact_publish` with a source, the same `slug`, `updateExisting: true` and the reviewed `expectedLatestArtifactId` |
| Move, pin or detach existing items | `artifact_set_project` with their global slugs. Preview first, then apply the reviewed batch |

### `artifact_publish`

```jsonc
{
  "source": { "type": "path", "path": "./report.md" },   // or content / folder
  "title": "Training run explanation",
  "slug": "training-run-explanation",                     // global identifier, generated if omitted
  "updateExisting": true,                                 // add a revision; false = conflict on an existing slug
  "live": true,                                           // default for path/folder: edits show on refresh; false = frozen snapshot
  "tags": ["ml", "report"],
  "renderer": { "options": { "allowScripts": false } }    // optional: disable scripts for this artifact
}
```

Returns the preview URL, a raw URL, an MCP `resource_link`, and structured `artifact`/`publication` objects. Every publish records a revision at `<preview URL>/r/:artifactId`. A live revision can serve changed bytes. Use `live: false` to freeze file contents.

Use `project` for a new member and `createProjectName` to explicitly create a missing project. On update, an omitted project keeps the current membership. Supply `expectedLatestArtifactId` to reject stale writes. Grouped results include `urls.project` and a project summary.

### `artifact_list`

Filter by `query`, `tags` or `kind`. Pass `cursor` to continue. Order by `createdAt | updatedAt | title`. The default list includes all members. Use `{"kind":["project"]}` for discovery, `{"project":"study"}` for one project or `{"scope":"shelf"}` for top-level cards. Add `"detail":"summary"` to omit provenance and revision arrays.

### `artifact_set_project`

Preview an exact selection first. A dry run is the default.

```json
{
  "slugs": ["report", "monitor"],
  "project": "study",
  "createProjectName": "Study",
  "expectedProject": null,
  "pinnedSlugs": ["monitor"],
  "dryRun": true
}
```

Apply the reviewed batch with `dryRun: false`. Optionally supply `expectedArtifacts`, a map from every selected slug to its reviewed latest artifact ID. For a move or a pin change, supply the existing `expectedProject` slug. Use `project: null` to detach. `pinnedSlugs` controls only the selected items. Omit it to preserve pins within the same project. An unchanged assignment adds no revision.

### `artifact_delete`

Remove a publication by `slug` — all revisions and stored files go with it. Irreversible. Supply `expectedLatestArtifactId` from `artifact_list` to reject deletion if a newer revision has arrived.
Detach members before deleting a project. A nonempty project cannot be deleted.

### Resources

`resources/list` advertises two fixed entries. Individual publications and artifacts are available through `resources/templates/list` and direct reads.

| URI for `resources/read` | Result |
|---|---|
| `skill://publish-artifact` | The bundled agent guide in Markdown, including project examples |
| `registry://publications` | Full JSON registry including projects and their members |
| `publication://study-report` | Metadata for the global slug including `project`, `previewUrl`, `latestArtifactId` and `revisions` |
| `artifact://<id>` | Source of a revision. For a project, read its `latestArtifactId` to get the JSON manifest with member and revision IDs and pins |

For example, an MCP client can request the installed skill with `{"jsonrpc":"2.0","id":1,"method":"resources/read","params":{"uri":"skill://publish-artifact"}}`.

## Multi-agent port discovery

N agents, one shelf, no coordination. The first `serve-mcp` to start binds a port (`--port`/`SERVE_MCP_PORT`, else ephemeral) and records its reachable URL in `<dataDir>/server.json`; every other serve-mcp process — agents, the CLI — finds that record, checks the pid is alive, and publishes into the running shelf instead of starting its own.

## Rendering & safety

Path and folder sources serve **live** by default — the shelf reads straight from the source on every request, so edits show on refresh (and the page breaks if the source moves). Publish with `live: false` (CLI: `--snapshot`) to freeze an immutable copy into the store (`~/.local/share/serve-mcp`) instead; inline `content` sources are always stored. Markdown/MDX renders through [Sätteri](https://satteri.bruits.org) (GFM, frontmatter, live `mermaid` diagrams); JSON pretty-prints; CSV becomes a table; folders serve as static sites.

HTML files and static folders run inline and same-shelf JavaScript by default inside a sandboxed iframe (without `allow-same-origin`). Set `stripScripts` to `true` to block scripts server-wide with CSP plus the iframe sandbox, or publish one artifact with `renderer.options.allowScripts: false`. Markdown and the other rendered formats stay script-blocked; Mermaid uses nonce-gated scripts.

Static-folder responses allow credential-free reads from the iframe's opaque `null` origin, so apps can `fetch()` their own files while the frame stays isolated. Other web origins and shelf APIs do not receive CORS access.

The server binds `127.0.0.1` unless you opt into `0.0.0.0`, and there is no auth — only expose it to networks you trust (a Tailscale tailnet qualifies; the open internet does not). Restrict path publishing with `SERVE_MCP_ALLOWED_ROOTS=/path/a:/path/b`.

### Folder navigation

Folders behave like a classic file server: each directory serves its own `index.html` / `index.md` / `README.md` (or pass `entrypoint`), `dir` redirects to `dir/` so relative and `../` links resolve, and directories without an index get a browsable listing with a `../` entry. In-folder Markdown/CSV/JSON render on the fly, and any file is downloadable with `?raw`.

Browsers can seek through embedded MP4 and WebM videos before the full file downloads. Static assets and raw downloads support single HTTP byte ranges. For chapter buttons, keep one `<video>` source and set `video.currentTime` to the chapter's start time in seconds.

The preview follows navigation at runtime: ordinary page links, app hash routes, `pushState` / `replaceState`, and Back/Forward update the outer URL and path field. Refresh and Copy URL retain the displayed location; no generated permalink page is needed for each app route.

The preview header uses a compact revision selector, with the newest revisions first. For folders, edit the path beside the revision selector and press Enter to open another file. Paths, query strings and anchors survive revision changes; **Copy URL** copies the current deep link. Description, provenance and Raw are in the header’s details menu.

### Provenance capture

The source directory, Git branch, remote and commit appear on gallery cards and under **⋯** in the single-row preview header. Metadata is read directly from `.git` files.

## HTTP routes

```txt
GET    /                         gallery (search, pinned, recent)
GET    /p/:slug                  project or standalone item, redirects for grouped items
GET    /p/:project/:member       project member, also supports /r/:artifactId and /f/* suffixes
GET    /p/:slug/f/*              a file within the latest folder revision
GET    /p/:slug/r/:artifactId    a specific revision
GET    /p/:slug/r/:artifactId/f/* a file within a specific folder revision
GET    /raw/:artifactId          original source
GET    /meta/:artifactId         artifact metadata JSON
GET    /api/publications         JSON list (q, tag, kind, project, scope, detail, cursor, limit)
PUT    /api/publications/:slug/project   set membership or pin (JSON, applies unless dryRun is true)
DELETE /api/publications/:slug   remove a publication and all its revisions (requires If-Match)
```

For HTTP deletion, read `id` and `latestArtifactId` from `GET /api/publications` and send `If-Match: "<id>:<latestArtifactId>"`, including the double quotes. The server checks both values inside the write transaction. Missing preconditions return 428 and stale ones return 412. Refresh and review the current publication before trying again.

## Lifecycle: who keeps the shelf alive

A shelf runs in one of three modes:

1. **Session-managed** (default) — the first MCP session on the machine becomes the shelf as a side effect and it lives as long as that session; the next session takes over. Zero setup, but the shelf has gaps when no session is open, and the URL changes unless you set a fixed port.
2. **Foreground** — `serve-mcp serve` in a terminal. Ctrl-C kills it, nothing respawns it.
3. **Service-managed** (recommended) — the OS supervises it: starts at login, restarts on crash, independent of any session or terminal.

`serve-mcp` shows which one is running; `serve-mcp restart` (alias `apply`) restarts it — through the supervisor when the service is installed, by pid otherwise. The service mode is [the permanent setup](#the-permanent-setup) from the top. Manage it with `serve-mcp service start|stop|restart|status|logs|uninstall`. Everything is user-level — no root/admin:

- **macOS** — launchd agent (`io.github.saidmukhamad.serve-mcp` in `~/Library/LaunchAgents`), KeepAlive supervision, logs in `<dataDir>/serve.log`.
- **Linux** — systemd user unit, `Restart=on-failure`, logs in the journal. To survive logout: `loginctl enable-linger $USER`. On WSL, systemd user services are often unavailable — run `serve-mcp serve` in tmux instead.
- **Windows** — Task Scheduler task registered from XML (no admin): starts hidden at logon via `wscript`, restarts on failure, logs in `<dataDir>\serve.log`.

The service pins the current runtime and package paths (shown on install) — re-run `service install` after upgrading either.

## Tailscale / LAN access

To reach the shelf from other machines, set `host` to `0.0.0.0` (the permanent setup above does this). Advertised URLs then pick the best reachable name automatically: MagicDNS name (learned via reverse DNS through Quad100 and verified with the system resolver, so it's only used when peers can actually resolve it) → Tailscale IP (`100.64.0.0/10`) → first LAN address. Tailnet detection needs no Tailscale tooling — it keys off the interface's CGNAT address and Tailscale's ULA prefix.

## CLI

```bash
serve-mcp ./report.md                            # publish anything, get its URL
serve-mcp .                                      # serve this directory, live
serve-mcp                                        # status: running shelf + what's on it
serve-mcp config host 0.0.0.0                    # set config (host, port, baseUrl)
serve-mcp serve                                  # HTTP shelf only
serve-mcp publish ./report.md --title "Report"   # the longhand, with options
serve-mcp list                                   # (also discovers a running shelf)
serve-mcp list --kind project
serve-mcp project report monitor --project study --create-project Study --pin monitor  # preview
serve-mcp project report monitor --project study --create-project Study --pin monitor --apply
serve-mcp publish ./report.md --slug report --update --project study
serve-mcp list --project study
serve-mcp project report --detach --from study --apply
```

## Config

`serve-mcp config` shows it, `serve-mcp config <key> <value>` sets it (empty value unsets). Stored in `<dataDir>/config.json` (default `~/.local/share/serve-mcp/config.json`), everything optional:

```json
{
  "host": "0.0.0.0",
  "port": 7331,
  "baseUrl": "http://my-machine.tailnet.ts.net:7331",
  "allowedRoots": ["~/projects", "/srv/artifacts"],
  "stripScripts": false
}
```

- `host` — bind host, default `127.0.0.1`
- `port` — fixed port; omit for an ephemeral port + discovery via `server.json`
- `baseUrl` — advertised-URL override (e.g. a MagicDNS name)
- `allowedRoots` — restrict where `path`/`folder` publishing may read from (default: anywhere readable)
- `stripScripts` — block JavaScript in HTML and static-folder previews, default `false`

Env vars (`SERVE_MCP_HOST`, `SERVE_MCP_PORT`, `SERVE_MCP_BASE_URL`, `SERVE_MCP_DATA_DIR`, `SERVE_MCP_ALLOWED_ROOTS`, `SERVE_MCP_STRIP_SCRIPTS`) override the file; `--host`/`--port` flags override both.

## Development

Use [Bun](https://bun.com/docs/installation) 1.5.0 for development. CI reads the pinned version from `package.json` and runs `bun ci` to install exactly what's in `bun.lock`.

```bash
bun install
bun run start      # HTTP server
bun run mcp        # MCP over stdio
bun test           # Fast test run
bun run test       # Typecheck and run the Bun tests
bun run test:node  # Run the same tests under Node
bun run build      # Compile TypeScript into dist/
```

The published CLI targets Node.js 22.5+ and doesn't require Bun. Use Node 22.18+ or 24 for the Node test suite, which runs the TypeScript sources directly.

See [CHANGELOG.md](CHANGELOG.md) for changes and [Releasing to npm](docs/releasing.md) for trusted publishing, stable releases (`@latest`) and development builds (`@dev`).

MIT.
