---
name: publish-artifact
description: Use serve-mcp to publish browser previews of reports, HTML, Markdown, data or folders, revise an existing preview, or organize shelf publications into projects. Use when producing a viewable deliverable or when the user asks for a preview, link or project.
allowed-tools: mcp__serve-mcp__artifact_publish mcp__serve-mcp__artifact_list mcp__serve-mcp__artifact_set_project
---

Publish viewable deliverables on the local serve-mcp shelf and share the preview URL. Prefer the shelf over temporary web servers or hosted copies for local previews. Use the connected server's tool names. Examples below use the short MCP names.

## Find the right target

- **Discover projects** with `artifact_list({"kind":["project"],"detail":"summary"})`. Use `{"scope":"shelf"}` for top-level cards. An unscoped list includes individual members.
- **Look up an existing item** with `artifact_list({"project":"study","query":"report","detail":"summary"})`. Check the shelf, global `slug`, current `project` and `latestArtifactId`. Pass `nextCursor` as `cursor` with the same filters to continue.
- **Check project support** if the client lacks `artifact_set_project` or the `project` field on `artifact_publish`. Older connections can silently ignore project fields. Reconnect to the updated server before a project write. Standalone publishing still works.

## Publish or revise

If the server supports `publisher`, supply a known agent (`codex`, `claude`, or `agy`) and optionally the actual model ID. Omit unknown values. Keep session IDs out of arguments and content. Only a client wrapper that saves its own mapping should set `publisher.localResume`.

For generated text, call `artifact_publish` with inline content. This example creates the first member of a new project.

```json
{
  "project": "study",
  "createProjectName": "Study",
  "slug": "study-report",
  "source": {"type": "content", "filename": "report.md", "content": "# First results"}
}
```

- **Existing project** — omit `createProjectName`. Use it only to create a project intentionally. Omit both project fields for a new standalone item.
- **Local file or site** — use `{"type":"path","path":"/absolute/report.md"}` or `{"type":"folder","path":"/absolute/site"}` as `source`. Paths resolve on the server machine and serve live by default. Set `live: false` on the publish request to preserve the bytes. A disk edit alone does not advance project history.
- **Another revision** — reuse the member’s global `slug` with `updateExisting: true` and set `expectedLatestArtifactId` to the reviewed ID. Omit `project` to retain membership. Republishing advances the project once. After a stale result or uncertain write, re-read the item before retrying.
- **Share** `urls.preview` for the item or `urls.project` for the collection. For a member shown at `/p/study/report`, the write slug may be `study-report`. Use the returned URL and slug verbatim.

## Organize published items

To move a report from `study` to an existing `archive` project and pin it there, preview with `artifact_set_project`.

```json
{
  "slugs": ["study-report"],
  "expectedProject": "study",
  "project": "archive",
  "pinnedSlugs": ["study-report"],
  "dryRun": true
}
```

Check each proposed move, pin and revision. To apply the intended changes, repeat with `dryRun: false` and `expectedArtifacts` mapping every selected slug to its reviewed `latestArtifactId`. Use separate batches for different current parents.

- **Add a standalone item** with `expectedProject: null`.
- **Change pins in place** by setting both project fields to the current parent. List just the selected members to pin in `pinnedSlugs`. An empty array unpins the selection.
- **Detach** with `project: null` and the current `expectedProject`. Omit `pinnedSlugs`. The publication and its history survive. `artifact_delete` removes all revisions and requires explicit deletion intent.

## Read without publishing

Use `publication://study-report` for current metadata and `artifact://<latestArtifactId>` for its source. For project history, read `publication://study` and open an artifact ID from `revisions` to inspect the recorded member IDs and pins.
