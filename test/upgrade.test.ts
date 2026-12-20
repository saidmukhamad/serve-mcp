import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { upgrade } from "../src/upgrade.ts";

const name = "@saidmukhamad/serve-mcp";
const options = { current: "0.0.9", check: false, bin: "unused" };

test("the upgrade subcommand takes precedence over a path and runs without a shelf", {
  skip: process.platform === "win32", // This fixture puts a POSIX npm stub on PATH.
}, t => {
  const { root } = fixture(t);
  fs.mkdirSync(path.join(root, "upgrade"));
  const data = path.join(root, "data");
  fs.writeFileSync(path.join(root, "npm"), `#!/bin/sh
[ "$1" = view ] || exit 1
echo '"99.0.0"'
`, { mode: 0o755 });
  const cli = fileURLToPath(new URL("../bin/serve-mcp.ts", import.meta.url));
  const run = (flag: string) => spawnSync(process.execPath, [cli, "upgrade", flag], {
    cwd: root, encoding: "utf8", env: { ...process.env, PATH: root, SERVE_MCP_DATA_DIR: data },
  });
  const result = run("--check");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /99\.0\.0.*update available/);
  assert.equal(run("--typo").status, 1);
  assert.equal(fs.existsSync(data), false);
});

function fixture(t: TestContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "serve-mcp upgrade "));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, name);
  const bin = path.join(dir, "dist/bin/serve-mcp.js");
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, "");
  const writeVersion = (version: string) => {
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ name, version }));
  };
  writeVersion(options.current);
  return { root, dir, bin, writeVersion };
}

test("upgrade --check only reads latest, even outside a global installation", () => {
  const message = upgrade({ ...options, check: true }, args => {
    assert.deepEqual(args, ["view", "--global", `${name}@latest`, "version", "--json"]);
    return '"0.0.14"';
  });
  assert.match(message, /0\.0\.9.*0\.0\.14.*update available/);
});

test("upgrade skips current and newer versions without touching the installation", () => {
  for (const current of ["0.0.14", "0.0.15-dev.abc", "0.1.0"]) {
    const message = upgrade({ ...options, current }, args => {
      assert.equal(args[0], "view");
      return '"0.0.14"';
    });
    assert.match(message, current === "0.0.14" ? /up to date/ : /Skipping downgrade/);
  }
});

test("upgrade pins a newer stable release, verifies disk and explains how to reload", t => {
  const { root, bin, writeVersion } = fixture(t);
  const calls: string[][] = [];
  const result = upgrade({ ...options, bin }, args => {
    calls.push(args);
    if (args[0] === "view") return '"0.0.14"';
    if (args[0] === "root") return root;
    writeVersion("0.0.14");
    return "";
  });
  assert.deepEqual(calls.slice(1), [
    ["root", "--global"],
    ["install", "--global", "--engine-strict", `${name}@0.0.14`],
  ]);
  assert.match(result, /0\.0\.9 → 0\.0\.14/);
  assert.match(result, /service restart/);
  assert.match(result, /reconnect MCP clients/);
});

test("upgrade rejects broken registry responses and propagates npm failures", t => {
  for (const raw of ["", "{}", '"0.0.15-dev"', '"latest"', '"1.0.0 --force"']) {
    assert.throws(() => upgrade(options, args => {
      assert.equal(args[0], "view");
      return raw;
    }), /npm (returned|did not return)/);
  }
  assert.throws(() => upgrade(options, () => { throw new Error("offline"); }), /offline/);
  const { root, bin } = fixture(t);
  const npm = (args: string[]) => args[0] === "view" ? '"0.0.14"' : root;
  assert.throws(() => upgrade({ ...options, bin }, args => {
    if (args[0] === "install") throw new Error("permission denied");
    return npm(args);
  }), /permission denied/);
  assert.throws(() => upgrade({ ...options, bin }, npm), /Could not verify/);
});

test("upgrade refuses a different npm prefix and a globally linked checkout", t => {
  const { root, dir, bin } = fixture(t);
  const other = fixture(t);
  const npm = (args: string[]) => {
    assert.notEqual(args[0], "install");
    return args[0] === "view" ? '"0.0.14"' : root;
  };
  assert.throws(() => upgrade({ ...options, bin: other.bin }, npm), /npm prefix/);
  fs.renameSync(dir, path.join(root, "unlinked"));
  fs.symlinkSync(other.dir, dir, "junction");
  assert.throws(() => upgrade({ ...options, bin }, npm), /checkout/);
});
