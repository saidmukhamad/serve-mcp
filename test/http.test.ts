import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createApp } from "../src/http.ts";
import { makeDeps } from "./helpers.ts";

function setup() {
  const deps = makeDeps();
  const app = createApp(deps);
  const get = (p: string, method = "GET") => app.request(p, { method });
  return { ...deps, app, get };
}

test("gallery, shell, frame, raw, api", async () => {
  const { store, registry, get, cleanup } = setup();
  const ing = store.ingest({
    type: "content",
    content: "# Report\n\n<script>alert(1)</script>",
    filename: "report.md",
  });
  registry.publish({ ingested: ing, title: "The Report", sourceType: "content", tags: ["x"] });

  const gallery = await get("/");
  assert.equal(gallery.status, 200);
  assert.match(await gallery.text(), /The Report/);

  const shell = await get("/p/the-report");
  assert.equal(shell.status, 200);
  const shellHtml = await shell.text();
  assert.match(shellHtml, /sandbox="[^"]*"/, "iframe must be sandboxed");
  assert.doesNotMatch(shellHtml, /allow-scripts/, "no scripts without opt-in");
  assert.ok(shell.headers.get("content-security-policy"));
  assert.ok(shellHtml.includes(`id="frame-link" href="/frame/${ing.id}"`));
  assert.ok(shellHtml.includes(`href="/raw/${ing.id}"`));
  assert.doesNotMatch(shellHtml, /aria-label="(Directory|Publisher|Session|Repository)"/);

  const frame = await get(`/frame/${ing.id}`);
  assert.equal(frame.status, 200);
  assert.match(frame.headers.get("content-security-policy")!, /script-src 'none'/);
  assert.match(await frame.text(), /<h1>Report<\/h1>/);

  const raw = await get(`/raw/${ing.id}`);
  assert.equal(raw.status, 200);
  assert.match(await raw.text(), /# Report/);

  const api = await get("/api/publications");
  const json = (await api.json()) as { publications: { previewUrl: string }[] };
  assert.equal(json.publications.length, 1);
  assert.match(json.publications[0]!.previewUrl, /\/p\/the-report$/);

  assert.equal((await get("/p/nope")).status, 404);
  assert.equal((await get("/frame/art_nope")).status, 404);
  cleanup();
});

test("html scripts run by default and can be disabled per artifact", async () => {
  const { store, registry, get, cleanup } = setup();
  const ing = store.ingest({ type: "content", content: "<h1>hi</h1><script>x()</script>", filename: "p.html" });
  registry.publish({ ingested: ing, title: "Plain", sourceType: "content" });
  const frame = await get(`/frame/${ing.id}`);
  assert.doesNotMatch(frame.headers.get("content-security-policy")!, /script-src 'none'/);
  assert.match(await (await get("/p/plain")).text(), /sandbox="[^"]*allow-scripts[^"]*"/);

  const ing2 = store.ingest({ type: "content", content: "<script>x()</script>", filename: "app.html" });
  registry.publish({
    ingested: ing2,
    title: "App",
    sourceType: "content",
    renderer: { name: "html-sandbox", options: { allowScripts: false } },
  });
  const frame2 = await get(`/frame/${ing2.id}`);
  assert.match(frame2.headers.get("content-security-policy")!, /script-src 'none'/);
  const shell2 = await get("/p/app");
  assert.doesNotMatch(await shell2.text(), /allow-scripts/);
  cleanup();
});

test("stripScripts config forces HTML scripts off", async () => {
  const { store, registry, config, get, cleanup } = setup();
  config.stripScripts = true;
  const ing = store.ingest({
    type: "content",
    content: "<button onclick=\"go()\">go</button><script>go()</script>",
    filename: "locked.html",
  });
  registry.publish({
    ingested: ing,
    title: "Locked",
    sourceType: "content",
    renderer: { options: { allowScripts: true } },
  });

  const frame = await get(`/frame/${ing.id}`);
  assert.match(frame.headers.get("content-security-policy")!, /script-src 'none'/);
  assert.doesNotMatch(await (await get("/p/locked")).text(), /allow-scripts/);
  cleanup();
});

test("shell and gallery show description and git provenance", async () => {
  const { store, registry, get, cleanup } = setup();
  const ing = store.ingest({ type: "content", content: "# r", filename: "report.md" });
  registry.publish({
    ingested: ing,
    title: "Prov Report",
    description: "Weekly numbers",
    sourceType: "path",
    sourceLabel: "./report.md",
    context: {
      path: "/home/dev/proj/report.md",
      git: { branch: "main", remote: "git@github.com:acme/widgets.git", commit: "a".repeat(40) },
    },
  });

  const shell = await (await get("/p/prov-report")).text();
  assert.match(shell, /Weekly numbers/);
  assert.ok(shell.includes('<code title="/home/dev/proj/">/home/dev/proj/</code>'));
  assert.ok(shell.includes('<code>main</code>'));
  assert.ok(shell.includes('href="https://github.com/acme/widgets" target="_blank" rel="noopener"'));
  assert.ok(shell.includes('<span>acme/widgets</span>'));
  assert.ok(!shell.includes('id="session-id"'));

  const gallery = await (await get("/")).text();
  assert.match(gallery, /Weekly numbers/);
  assert.ok(gallery.includes('<code>/home/dev/proj/</code> <span class="branch">(main)</span>'));
  assert.match(gallery, /github\.com\/acme\/widgets/);
  cleanup();
});

test("gallery cards: cover link opens publication, menu offers raw + delete; DELETE removes everything", async () => {
  const { store, registry, get, app, cleanup } = setup();
  const ing = store.ingest({ type: "content", content: "# bye", filename: "bye.md" });
  const { publication } = registry.publish({ ingested: ing, title: "Bye", slug: "bye", sourceType: "content" });

  const gallery = await (await get("/")).text();
  assert.match(gallery, /<a class="cover" href="\/p\/bye"/);
  assert.match(gallery, /<details class="menu">/);
  assert.match(gallery, new RegExp(`href="/raw/${ing.id}"`));
  assert.match(gallery, /data-del="bye"/);

  const artifactDir = store.dirFor(ing.id);
  const fs = await import("node:fs");
  assert.ok(fs.existsSync(artifactDir));

  assert.ok(gallery.includes(`data-id="${publication.id}" data-current="${ing.id}"`));
  assert.equal((await get("/api/publications/bye", "DELETE")).status, 428);
  const del = await app.request("/api/publications/bye", {
    method: "DELETE", headers: { "If-Match": `"${publication.id}:${ing.id}"` },
  });
  assert.equal(del.status, 200);
  assert.equal(((await del.json()) as { revisions: number }).revisions, 1);
  assert.equal((await get("/p/bye")).status, 404);
  assert.equal((await get(`/frame/${ing.id}`)).status, 404);
  assert.equal(fs.existsSync(artifactDir), false, "artifact files removed from store");

  assert.equal((await get("/api/publications/nope", "DELETE")).status, 404);
  cleanup();
});

test("mermaid markdown: nonce-gated scripts, injected scripts stay blocked", async () => {
  const { store, registry, get, cleanup } = setup();
  const md = "# D\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n<script>evil()</script>\n";
  const ing = store.ingest({ type: "content", content: md, filename: "diagram.md" });
  registry.publish({ ingested: ing, title: "Diagram", slug: "diagram", sourceType: "content" });

  const frame = await get(`/frame/${ing.id}`);
  const csp = frame.headers.get("content-security-policy")!;
  const nonce = csp.match(/script-src 'nonce-([^']+)'/)?.[1];
  assert.ok(nonce, "CSP must be nonce-based for mermaid frames");
  const scriptSrc = csp.split(";").find((d) => d.trim().startsWith("script-src"))!;
  assert.doesNotMatch(scriptSrc, /unsafe-inline|'self'/, "script-src is nonce-only");
  const html = await frame.text();
  assert.match(html, /<pre class="mermaid">flowchart LR/);
  assert.match(html, new RegExp(`<script nonce="${nonce}" src="/vendor/mermaid.js">`));
  assert.match(html, /<script>evil\(\)<\/script>/, "injected tag present but has no nonce");

  const shell = await (await get("/p/diagram")).text();
  assert.match(shell, /sandbox="[^"]*allow-scripts[^"]*"/, "shell iframe allows scripts for mermaid");
  assert.doesNotMatch(shell, /allow-same-origin/);

  const vendor = await get("/vendor/mermaid.js");
  assert.equal(vendor.status, 200);
  assert.match(vendor.headers.get("content-type")!, /javascript/);

  // markdown without mermaid keeps the locked-down frame
  const plain = store.ingest({ type: "content", content: "# p", filename: "p.md" });
  registry.publish({ ingested: plain, title: "Plain md", sourceType: "content" });
  const plainFrame = await get(`/frame/${plain.id}`);
  assert.match(plainFrame.headers.get("content-security-policy")!, /script-src 'none'/);
  const plainShell = await (await get("/p/plain-md")).text();
  assert.doesNotMatch(plainShell, /allow-scripts/);
  cleanup();
});

test("markdown external links open in a new tab; internal links stay in-frame", async () => {
  const { store, registry, get, cleanup } = setup();
  const ing = store.ingest({
    type: "content",
    content: "[docs](https://tailscale.com/kb) and [local](other.md)",
    filename: "links.md",
  });
  registry.publish({ ingested: ing, title: "Links", sourceType: "content" });
  const html = await (await get(`/frame/${ing.id}`)).text();
  assert.match(html, /<a href="https:\/\/tailscale\.com\/kb" target="_blank" rel="noopener">/);
  assert.match(html, /<a href="other\.md">/);
  cleanup();
});

test("static folder serving with traversal protection", async () => {
  const { store, registry, get, dataDir, cleanup } = setup();
  const site = path.join(dataDir, "site");
  fs.mkdirSync(path.join(site, "sub"), { recursive: true });
  fs.writeFileSync(path.join(site, "index.html"), "<h1>site home</h1>");
  fs.writeFileSync(path.join(site, "sub", "style.css"), "body{color:red}");
  const ing = store.ingest({ type: "folder", path: site });
  registry.publish({ ingested: ing, title: "Site", sourceType: "folder" });

  const redirect = await get(`/frame/${ing.id}`);
  assert.equal(redirect.status, 302);

  const home = await get(`/frame/${ing.id}/`);
  assert.equal(home.status, 200);
  assert.doesNotMatch(home.headers.get("content-security-policy")!, /script-src 'none'/);
  assert.match(await home.text(), /site home/);
  assert.match(await (await get("/p/site")).text(), /sandbox="[^"]*allow-scripts[^"]*"/);

  const css = await get(`/frame/${ing.id}/sub/style.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get("content-type")!, /text\/css/);
  assert.equal(await css.text(), "body{color:red}");

  const evil = await get(`/frame/${ing.id}/..%2f..%2fregistry.sqlite`);
  assert.equal(evil.status, 404);
  cleanup();
});

test("folder media supports seeking without changing the HTML preview or download headers", async (t) => {
  const { store, registry, app, dataDir, cleanup } = setup();
  t.after(cleanup);
  const site = path.join(dataDir, "player");
  fs.mkdirSync(site);
  fs.writeFileSync(path.join(site, "index.html"), '<video controls src="clip.mp4"></video>');
  const bytes = Buffer.from([0, 0xff, 0x80, 3, 4, 5, 6, 7]);
  fs.writeFileSync(path.join(site, "clip.mp4"), bytes);
  const ing = store.ingest({ type: "folder", path: site });
  registry.publish({ ingested: ing, title: "Player", sourceType: "folder" });
  const base = `/frame/${ing.id}/`;
  const home = await app.request(base, { headers: { Range: "bytes=0-1" } });
  assert.equal(home.status, 200);
  assert.equal(home.headers.get("accept-ranges"), null);
  assert.match(await home.text(), /<video controls/);

  for (const [range, start, end] of [
    ["bytes=0-1", 0, 1],
    ["bytes=0-", 0, 7],
    ["bytes=3-", 3, 7],
    ["bytes=2-4", 2, 4],
    ["bytes=7-99", 7, 7],
    ["bytes=-3", 5, 7],
    ["bytes=-99", 0, 7],
  ] as const) {
    const res = await app.request(base + "clip.mp4", { headers: { Range: range, Origin: "null" } });
    assert.equal(res.status, 206, range);
    assert.equal(res.headers.get("accept-ranges"), "bytes");
    assert.equal(res.headers.get("content-range"), `bytes ${start}-${end}/8`);
    assert.equal(res.headers.get("content-length"), String(end - start + 1));
    assert.equal(res.headers.get("content-type"), "video/mp4");
    assert.equal(res.headers.get("access-control-allow-origin"), "null");
    assert.match(res.headers.get("content-security-policy")!, /sandbox/);
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), bytes.subarray(start, end + 1));
  }
  const download = await app.request(base + "clip.mp4?raw=1", { headers: { Range: "bytes=0-0" } });
  assert.equal(download.status, 206);
  assert.equal(download.headers.get("content-disposition"), 'attachment; filename="clip.mp4"');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes.subarray(0, 1));
});

test("raw live files handle HEAD, invalid ranges, If-Range, and changes in size", async (t) => {
  const { store, registry, app, dataDir, cleanup } = setup();
  t.after(cleanup);
  const file = path.join(dataDir, "clip.webm");
  fs.writeFileSync(file, "012345");
  const ing = store.ingest({ type: "path", path: file }, undefined, true);
  registry.publish({ ingested: ing, title: "Clip", sourceType: "path" });
  const url = `/raw/${ing.id}`;
  const head = await app.request(url, { method: "HEAD", headers: { Range: "bytes=1-2" } });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-length"), "6");
  assert.equal(head.headers.get("accept-ranges"), "bytes");
  assert.equal(head.body, null);

  const fullRequests: Record<string, string>[] = [
    {}, { Range: "items=1-2" }, { Range: "bytes=1-2,4-5" }, { Range: "bytes=3-1" },
    { Range: "bytes=-" }, { Range: "bytes=2-", "If-Range": '"stale"' },
  ];
  for (const headers of fullRequests) {
    const res = await app.request(url, { headers });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-range"), null);
    assert.equal(res.headers.get("content-length"), "6");
    assert.equal(await res.text(), "012345");
  }

  for (const range of ["bytes=6-", "bytes=-0", "bytes=99999999999999999999-"]) {
    const res = await app.request(url, { headers: { Range: range } });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("content-range"), "bytes */6");
    assert.equal(await res.text(), "");
  }
  fs.appendFileSync(file, "678");
  const tail = await app.request(url, { headers: { Range: "bytes=6-" } });
  assert.equal(tail.status, 206);
  assert.equal(tail.headers.get("content-range"), "bytes 6-8/9");
  assert.equal(await tail.text(), "678");
  fs.truncateSync(file);
  const empty = await app.request(url);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get("content-length"), "0");
  assert.equal(await empty.text(), "");
  const pastEnd = await app.request(url, { headers: { Range: "bytes=0-" } });
  assert.equal(pastEnd.status, 416);
  assert.equal(pastEnd.headers.get("content-range"), "bytes */0");
});

test("sandboxed folder apps can fetch their own files without becoming same-origin", async () => {
  const { store, registry, app, get, dataDir, cleanup } = setup();
  const site = path.join(dataDir, "app");
  fs.mkdirSync(site);
  fs.writeFileSync(path.join(site, "index.html"), '<script>fetch("data.json?raw")</script>');
  fs.writeFileSync(path.join(site, "data.json"), '{"ok":true}');
  const ing = store.ingest({ type: "folder", path: site });
  registry.publish({ ingested: ing, title: "Fetch App", sourceType: "folder" });

  const response = await app.request(`/frame/${ing.id}/data.json?raw`, { headers: { Origin: "null" } });
  assert.equal(response.headers.get("access-control-allow-origin"), "null");
  assert.equal(response.headers.get("vary"), "Origin");
  assert.deepEqual(await response.json(), { ok: true });

  const external = await app.request(`/frame/${ing.id}/data.json?raw`, { headers: { Origin: "https://example.com" } });
  assert.equal(external.headers.get("access-control-allow-origin"), null);
  assert.deepEqual(await external.json(), { ok: true });
  const api = await app.request("/api/publications", { headers: { Origin: "null" } });
  assert.equal(api.headers.get("access-control-allow-origin"), null);
  assert.doesNotMatch(await (await get("/p/fetch-app")).text(), /allow-same-origin/);
  cleanup();
});

test("folder navigation: per-dir indexes, dir redirect, ../ listing links", async () => {
  const { store, registry, get, dataDir, cleanup } = setup();
  const site = path.join(dataDir, "docs");
  fs.mkdirSync(path.join(site, "guides"), { recursive: true });
  fs.mkdirSync(path.join(site, "assets"), { recursive: true });
  fs.writeFileSync(path.join(site, "index.md"), "# Docs home\n\n[guide](guides/setup.md)");
  fs.writeFileSync(path.join(site, "guides", "index.md"), "# Guides\n\n[back home](../index.md)");
  fs.writeFileSync(path.join(site, "guides", "setup.md"), "# Setup\n\n![chart](../assets/chart.csv)");
  fs.writeFileSync(path.join(site, "assets", "chart.csv"), "x,y\n1,2\n");
  const ing = store.ingest({ type: "folder", path: site });
  registry.publish({ ingested: ing, title: "Docs", sourceType: "folder" });

  const home = await get(`/frame/${ing.id}/`);
  assert.match(await home.text(), /Docs home/, "root index.md renders");

  const dirNoSlash = await get(`/frame/${ing.id}/guides`);
  assert.equal(dirNoSlash.status, 302);
  assert.match(dirNoSlash.headers.get("location")!, /\/guides\/$/);

  const guides = await get(`/frame/${ing.id}/guides/`);
  assert.match(await guides.text(), /<h1>Guides<\/h1>/, "nested dir serves its own index.md");
  assert.match(await (await get(`/frame/${ing.id}/guides/`)).text(), /href="\.\.\/index\.md"/);

  const upLink = await get(`/frame/${ing.id}/index.md`);
  assert.equal(upLink.status, 200, "../index.md from guides/ resolves to a served file");

  const asset = await get(`/frame/${ing.id}/assets/chart.csv`);
  assert.equal(asset.status, 200, "../assets/chart.csv from guides/setup.md resolves");
  assert.match(asset.headers.get("content-type")!, /text\/html/, "csv renders as a view");
  const assetHtml = await asset.text();
  assert.match(assetHtml, /<table>/);
  assert.match(assetHtml, /href="\?raw"/, "rendered view links to the raw file");

  const rawAsset = await get(`/frame/${ing.id}/assets/chart.csv?raw`);
  assert.match(rawAsset.headers.get("content-type")!, /text\/csv/, "?raw serves the actual file");
  assert.match(rawAsset.headers.get("content-disposition")!, /attachment/);
  assert.match(await rawAsset.text(), /x,y/);

  const listing = await get(`/frame/${ing.id}/assets/`);
  assert.equal(listing.status, 200);
  const listingHtml = await listing.text();
  assert.match(
    listingHtml,
    /<a href="\.\.\/">\.\.\//,
    "listing ../ uses native frame navigation so pinned revisions are preserved"
  );
  assert.match(
    listingHtml,
    /<a href="chart\.csv">chart\.csv/,
    "listing entries navigate within the current artifact"
  );

  const deep = await get(`/p/docs/f/assets/`);
  assert.equal(deep.status, 200, "folder deep link reloads to the same place");
  const deepHtml = await deep.text();
  assert.match(deepHtml, new RegExp(`src="/frame/${ing.id}/assets/"`), "shell frames the deep path");
  assert.match(deepHtml, /id="folder-path"[^>]*value="\/assets\/"/, "path field shows the folder position");
  assert.equal((await get(`/p/docs/f/nope.md`)).status, 404);
  cleanup();
});

test("folder without any index gets a browsable listing", async () => {
  const { store, registry, get, dataDir, cleanup } = setup();
  const folder = path.join(dataDir, "dump");
  fs.mkdirSync(path.join(folder, "logs"), { recursive: true });
  fs.writeFileSync(path.join(folder, "data.json"), "{}");
  fs.writeFileSync(path.join(folder, "logs", "run.log"), "ok");
  const ing = store.ingest({ type: "folder", path: folder });
  registry.publish({ ingested: ing, title: "Dump", sourceType: "folder" });

  const listing = await get(`/frame/${ing.id}/`);
  assert.equal(listing.status, 200);
  const html = await listing.text();
  assert.match(html, /logs\//);
  assert.match(html, /data\.json/);
  assert.doesNotMatch(html, /href="\.\.\/"/, "no ../ at folder root");

  const raw = await get(`/raw/${ing.id}`);
  assert.equal(raw.status, 302, "raw of index-less folder redirects to listing");
  cleanup();
});

test("hundreds of revisions stay in one selector with latest and pinned selections", async (t) => {
  const { store, registry, get, cleanup } = setup();
  t.after(cleanup);
  const ids: string[] = [];
  for (let i = 0; i < 902; i++) {
    const ing = store.ingest({ type: "content", content: `# ${i}`, filename: "report.md" });
    registry.publish({ ingested: ing, title: "History", slug: "history", sourceType: "content", updateExisting: true });
    ids.push(ing.id);
  }
  const latest = await (await get("/p/history")).text();
  assert.match(latest, /<select[^>]*aria-label="Revision">/);
  assert.equal((latest.match(/<option /g) ?? []).length, 903);
  assert.match(latest, /value="\/p\/history" selected>Latest · r902/);
  assert.doesNotMatch(latest, /<a[^>]*>r\d+<\/a>/);
  const pinned = await (await get(`/p/history/r/${ids[0]}`)).text();
  assert.match(pinned, new RegExp(`value="/p/history/r/${ids[0]}" selected>r1`));
});

test("folder paths keep revisions, queries, escaping and directory semantics", async (t) => {
  const { store, registry, get, dataDir, cleanup } = setup();
  t.after(cleanup);
  const site = path.join(dataDir, "routes");
  fs.mkdirSync(path.join(site, "docs"), { recursive: true });
  fs.writeFileSync(path.join(site, "docs", "a #1.html"), "<h1>old</h1>");
  const old = store.ingest({ type: "folder", path: site });
  registry.publish({ ingested: old, title: "Routes", slug: "routes", sourceType: "folder" });
  fs.writeFileSync(path.join(site, "docs", "a #1.html"), "<h1>new</h1>");
  const latest = store.ingest({ type: "folder", path: site });
  registry.publish({ ingested: latest, title: "Routes", slug: "routes", sourceType: "folder", updateExisting: true });

  const suffix = "/f/docs/a%20%231.html?mode=wide&x=1";
  const shell = await (await get(`/p/routes/r/${old.id}${suffix}`)).text();
  assert.ok(shell.includes(`id="frame-link" href="/frame/${old.id}/docs/a%20%231.html?mode=wide&amp;x=1"`));
  assert.ok(shell.includes(`href="/raw/${old.id}"`));
  assert.match(shell, new RegExp(`src="/frame/${old.id}/docs/a%20%231.html\\?mode=wide&amp;x=1"`));
  assert.match(shell, new RegExp(`data-base="/p/routes/r/${old.id}"`));
  assert.match(shell, /value="\/docs\/a%20%231.html\?mode=wide&amp;x=1"/);
  assert.match(shell, /value="\/p\/routes\/f\/docs\/a%20%231.html\?mode=wide&amp;x=1">Latest/);
  assert.match(await (await get(`/frame/${old.id}/docs/a%20%231.html`)).text(), /old/);
  assert.match(await (await get(`/frame/${latest.id}/docs/a%20%231.html`)).text(), /new/);
  assert.equal((await get(`/p/routes/r/${old.id}/f/docs?mode=wide`)).headers.get("location"), `/p/routes/r/${old.id}/f/docs/?mode=wide`);
  assert.equal((await get(`/frame/${old.id}/docs?mode=wide`)).headers.get("location"), `/frame/${old.id}/docs/?mode=wide`);
  assert.equal((await get("/p/routes/f/%ZZ")).status, 400);
  assert.equal((await get(`/frame/${old.id}/%ZZ`)).status, 400);
  assert.equal((await get("/p/routes/r/nope/f/docs/")).status, 404);
  assert.equal((await get(`/p/routes/r/${old.id}/f/..%2f..%2fregistry.sqlite`)).status, 404);
});

test("preview controls navigate within the publication and copy the current deep URL", async (t) => {
  const { runInNewContext } = await import("node:vm");
  const { store, registry, get, dataDir, cleanup } = setup();
  t.after(cleanup);
  const site = path.join(dataDir, "controls");
  fs.mkdirSync(site);
  fs.writeFileSync(path.join(site, "index.html"), "hello");
  const ing = store.ingest({ type: "folder", path: site });
  registry.publish({ ingested: ing, title: "Controls", sourceType: "folder" });
  const shell = await (await get("/p/controls")).text();
  const script = shell.match(/<script>([\s\S]*?)<\/script>/)![1]!;
  const handlers = new Map<string, (event: any) => unknown>();
  const element = (id: string) => ({ addEventListener: (event: string, fn: (event: any) => unknown) => handlers.set(`${id}:${event}`, fn) });
  const input = { value: "/docs/?q=one" };
  const frame = { src: `/frame/${ing.id}/` };
  const controls = {
    route: { ...element("route"), dataset: { base: `/p/controls/r/${ing.id}` } },
    revision: element("revision"),
    "folder-path": input,
    "copy-url": element("copy-url"),
    "frame-link": { href: "" },
  };
  let assigned = "", copied = "";
  const location = { origin: "http://shelf.test", href: "http://shelf.test/p/controls/f/docs/?q=one#section", hash: "#section", assign: (url: string) => { assigned = url; } };
  runInNewContext(script, {
    document: { querySelector: () => frame, getElementById: (id: keyof typeof controls) => controls[id] },
    window: { addEventListener() {} }, location, URL, navigator: { clipboard: { writeText: async (url: string) => { copied = url; } } }, setTimeout: () => {},
  });
  assert.equal(frame.src, `/frame/${ing.id}/#section`);
  assert.equal(controls["frame-link"].href, frame.src);
  input.value = "/docs/AGENT-LICENSE.html?mode=wide#terms";
  handlers.get("route:submit")!({ preventDefault() {} });
  assert.equal(assigned, `/p/controls/r/${ing.id}/f/docs/AGENT-LICENSE.html?mode=wide#terms`);
  input.value = "//other.test/file";
  handlers.get("route:submit")!({ preventDefault() {} });
  assert.equal(assigned, `/p/controls/r/${ing.id}/f/docs/AGENT-LICENSE.html?mode=wide#terms`, "external hosts are rejected");
  handlers.get("revision:change")!({ target: { selectedOptions: [{ dataset: { base: "/p/controls" } }] } });
  assert.equal(assigned, "/p/controls/f/docs/?q=one#section");
  await handlers.get("copy-url:click")!({ currentTarget: { textContent: "Copy URL" } });
  assert.equal(copied, location.href);
});
