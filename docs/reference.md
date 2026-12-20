# serve-mcp reference

[Quickstart](../README.md#quickstart) · [Services](#services) · [Config](#config) · [Projects](#projects) · [MCP](#mcp-tools) · [HTTP](#http-routes) · [Development](#development)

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

Markdown and MDX use [Sätteri](https://satteri.bruits.org) with nonce-gated Mermaid diagrams. JSON is formatted and CSV renders as a table. The shelf displays source directory and Git provenance when available.

Folders use `index.html`, `index.md` or `README.md`, or a specified `entrypoint`. Other directories show a listing. **Copy URL** preserves the current path, query and fragment. Add `?raw` to download a file. Static assets and raw downloads support single HTTP byte ranges for video seeking.

## HTTP routes

| Request | Result |
| --- | --- |
| `GET /` | Shelf and search |
| `GET /healthz` | Running version and features |
| `/mcp` | Streamable HTTP MCP endpoint |
| `GET /p/:slug` | Project or standalone publication, redirects for members |
| `GET /p/:project/:member` | Project member |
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
