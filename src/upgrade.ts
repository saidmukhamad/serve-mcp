import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import semver from "semver";

const PACKAGE = "@saidmukhamad/serve-mcp";

function runNpm(args: string[]): string {
  // npm.cmd requires a shell. On Windows run Node's bundled npm CLI directly.
  const windows = process.platform === "win32";
  const cli = path.join(path.dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
  if (windows && !fs.existsSync(cli)) throw new Error("Cannot find npm alongside Node.js. Install Node.js with npm.");
  const result = spawnSync(windows ? process.execPath : "npm", windows ? [cli, ...args] : args, {
    encoding: "utf8",
    stdio: ["ignore", args[0] === "install" ? "inherit" : "pipe", "inherit"],
  });
  if ((result.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    throw new Error("Cannot find npm on PATH. Install Node.js with npm.");
  }
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`npm ${args[0]} failed (${result.signal ?? result.status}).`);
  return result.stdout?.trim() ?? "";
}

function globalPackage(bin: string, root: string): string {
  // Resolve the global root but keep the expected package path literal. npm link
  // redirects that path into a checkout and must never be replaced by an install.
  const entry = fs.realpathSync(bin);
  if (path.isAbsolute(root) && fs.existsSync(root)) {
    const dir = path.join(fs.realpathSync(root), PACKAGE);
    if (entry === path.join(dir, "dist/bin/serve-mcp.js") && !entry.split(path.sep).includes("_npx")) return dir;
  }
  throw new Error(
    `This CLI is outside the active global npm installation (${entry}). ` +
    `Update the checkout or local dependency, use npx -y ${PACKAGE}@latest, or switch to the matching npm prefix.`
  );
}

interface UpgradeOptions {
  current: string;
  bin: string;
  check: boolean;
}

export function upgrade({ current, bin, check }: UpgradeOptions, npm = runNpm): string {
  if (!semver.valid(current)) throw new Error(`Invalid installed version: ${current}`);
  const raw = npm(["view", "--global", `${PACKAGE}@latest`, "version", "--json"]);
  let latest: unknown;
  try {
    latest = JSON.parse(raw);
  } catch {
    throw new Error("npm returned an unreadable version for serve-mcp.");
  }
  if (typeof latest !== "string" || semver.valid(latest) !== latest || semver.prerelease(latest)) {
    throw new Error("npm did not return a stable serve-mcp version for latest.");
  }
  const versions = `serve-mcp ${current} (npm latest ${latest})`;
  if (semver.eq(current, latest)) return `${versions} — already up to date.`;
  if (semver.gt(current, latest)) return `${versions} — installed version is newer. Skipping downgrade.`;
  if (check) return `${versions} — update available. For global npm installs, run \`serve-mcp upgrade\`.`;

  const dir = globalPackage(bin, npm(["root", "--global"]));
  npm(["install", "--global", "--engine-strict", `${PACKAGE}@${latest}`]);
  // The running process has the old package.json cached.
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  if (manifest.name !== PACKAGE || manifest.version !== latest || !fs.existsSync(bin)) {
    throw new Error(`Could not verify serve-mcp ${latest} after npm install. Check your npm prefix and run serve-mcp version.`);
  }
  return [
    `Upgraded serve-mcp ${current} → ${latest}.`,
    "If your service uses this installation, run `serve-mcp service restart`.",
    "Restart any manual server and reconnect MCP clients to load the new version.",
  ].join("\n");
}
