# serve-mcp

Give your agents one local shelf for reports, HTML previews, datasets and folders. Publish a file, open its URL in a browser and keep the same link as you revise it.

[Quickstart](#quickstart) · [Projects](#projects) · [Upgrading](#upgrading) · [Reference](docs/reference.md) · [Releases](https://github.com/saidmukhamad/serve-mcp/releases)

![The serve-mcp shelf with search and publication menus](https://raw.githubusercontent.com/saidmukhamad/serve-mcp/main/docs/gallery.png)

## Quickstart

Install with Node.js 22.5+ and npm.

```bash
npm install -g @saidmukhamad/serve-mcp
```

Connect your agent using the command for your client.

```bash
claude mcp add serve-mcp -- serve-mcp mcp
codex mcp add serve-mcp -- serve-mcp mcp
gemini mcp add serve-mcp serve-mcp mcp
```

For clients that use JSON, add this server.

```json
{
  "mcpServers": {
    "serve-mcp": { "command": "serve-mcp", "args": ["mcp"] }
  }
}
```

Start a new session and try **“Publish my report.md and give me the preview link.”** The first MCP session starts the shelf. Other agents on the same machine share it. Agents can read [the publishing skill](skills/publish-artifact/SKILL.md) at `skill://publish-artifact`.

## CLI

To try it without an agent, run `serve-mcp serve` in one terminal. In another, publish a file and open the URL it prints.

```bash
serve-mcp ./report.md
serve-mcp ./site --snapshot
serve-mcp list
```

Files and folders are **live** by default. Edit the source and refresh the browser. Use `--snapshot` to keep a copy that survives edits or deletion of the original.

Open **⋯ → Preview details** to view the rendered revision with **Frame** or its source with **Raw**. Frame opens in the same tab without the shelf toolbar.

## Publisher sessions

The Preview details menu shows the selected revision’s publisher and model when available. [Enable session IDs](docs/reference.md#publisher-sessions) to copy the full resume command for that revision.

## Projects

Choose **⋯ → Add to project…** on a shelf item. A project appears once in the list and moves up when you publish a new member revision. Inside, you can pin items, search and browse history. Old links still work when you move an item.

```bash
serve-mcp publish ./results.md --slug study-results --project study --create-project Study
serve-mcp publish ./results.md --slug study-results --update
serve-mcp list --project study
```

Share `/p/study/results` with readers. Keep using `study-results` for updates.

## The permanent setup

For stable URLs between sessions, install the background service on a fixed port.

```bash
serve-mcp config port 7331
serve-mcp service install
```

Open [the shelf](http://127.0.0.1:7331/). It listens on localhost by default and has **no authentication**. Read the [network settings](docs/reference.md#network-access) before sharing it across machines.

## Upgrading

On **0.0.14 or earlier**, run `npm install -g @saidmukhamad/serve-mcp@latest` once. For older shelves, check the [migration guide](docs/reference.md#upgrading-an-existing-shelf) first.

```bash
serve-mcp version           # installed CLI
serve-mcp upgrade --check   # compare with npm without installing
serve-mcp upgrade           # install and verify a newer stable release
```

If the service uses this global install, run `serve-mcp service restart`. Restart manual servers and reconnect MCP clients. [Other installation methods and version checks](docs/reference.md#installation-and-updates)

## More

- [MCP tools and resources](docs/reference.md#mcp-tools) · [HTTP routes](docs/reference.md#http-routes)
- [Configuration](docs/reference.md#config) · [Services](docs/reference.md#services) · [Rendering and safety](docs/reference.md#rendering-and-safety)
- [Development](docs/reference.md#development) · [Release process](docs/releasing.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE)
