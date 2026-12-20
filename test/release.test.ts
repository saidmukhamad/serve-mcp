import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("release notes select exactly one nonempty changelog entry and preserve Markdown", t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "serve-mcp-release-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL("../.github/release-notes.mjs", import.meta.url));
  fs.writeFileSync(path.join(cwd, "package.json"), '{"version":"1.2.3"}');
  const preview = (text: string) => {
    fs.writeFileSync(path.join(cwd, "CHANGELOG.md"), text);
    return spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  };
  const heading = "## [1.2.3] - 2026-12-20";
  const body = "### Added\n- Run `serve-mcp upgrade`.\n\n## Migration\nKeep **your links**.";
  const entry = `${heading}\n\n${body}\n`;
  const result = preview(`## [Unreleased]\nNext\n\n${entry}\n## [1.2.2]\nPrevious\n`);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, body + "\n");
  for (const invalid of ["## [1.2.30]\nWrong version", heading + "\n### Added\n", entry + entry]) {
    const failure = preview(invalid);
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /1\.2\.3/);
  }
});
