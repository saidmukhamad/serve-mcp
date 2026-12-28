import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { FRAME_NAVIGATION_JS, withNavigationBridge } from "../src/navigation.ts";
import { createApp } from "../src/http.ts";
import { makeDeps } from "./helpers.ts";

test("navigation bridge observes app history, hash changes, traversal and page loads", () => {
  const listeners = new Map<string, () => void>();
  const documentListeners = new Map<string, () => void>();
  let href = "http://shelf.test/frame/art_test/#/stream/shapes";
  const reports: { type: string; href: string }[] = [];
  const history = {
    state: null as unknown,
    pushState(this: unknown, state: unknown, unused: string, url: string) {
      assert.equal(this, history);
      if (url === "denied") throw new Error("denied");
      history.state = state;
      href = new URL(url, href).href;
      return "native-result";
    },
    replaceState(state: unknown, unused: string, url: string) { history.state = state; href = new URL(url, href).href; },
  };
  const window = { parent: { postMessage: (message: any, origin: string) => { assert.equal(origin, "*"); reports.push(message); } }, addEventListener: (name: string, fn: () => void) => listeners.set(name, fn) };
  runInNewContext(FRAME_NAVIGATION_JS, {
    window, history, location: { get href() { return href; } },
    document: { readyState: "loading", addEventListener: (name: string, fn: () => void) => documentListeners.set(name, fn) },
  });
  documentListeners.get("DOMContentLoaded")!();
  assert.equal(reports.at(-1)!.href, href);
  assert.equal(history.pushState({ app: 1 }, "", "#/stream/values"), "native-result");
  assert.equal(reports.at(-1)!.href, "http://shelf.test/frame/art_test/#/stream/values");
  history.replaceState({ app: 1 }, "", "?q=routes#/metric/test");
  assert.equal(reports.at(-1)!.href, "http://shelf.test/frame/art_test/?q=routes#/metric/test");
  for (const name of ["hashchange", "popstate", "pageshow"]) {
    href = `http://shelf.test/frame/art_test/#${name}`;
    listeners.get(name)!();
    assert.equal(reports.at(-1)!.href, href);
  }
  const count = reports.length;
  assert.throws(() => history.pushState(null, "", "denied"), /denied/);
  assert.equal(reports.length, count, "failed navigation must not be reported");
});

test("wrapper mirrors runtime routes, reloads them and rejects unrelated messages", async (t) => {
  const deps = makeDeps();
  t.after(deps.cleanup);
  const site = path.join(deps.dataDir, "site");
  fs.mkdirSync(path.join(site, "docs"), { recursive: true });
  fs.writeFileSync(path.join(site, "index.html"), "<!doctype html><html><head><script>app()</script></head><body>app</body></html>");
  fs.writeFileSync(path.join(site, "docs", "guide.html"), "<html><head></head><body>guide</body></html>");
  const ing = deps.store.ingest({ type: "folder", path: site });
  deps.registry.publish({ ingested: ing, title: "App", slug: "app", sourceType: "folder" });
  const app = createApp(deps);
  const shellBase = `/p/app/r/${ing.id}`;
  let outer = new URL(`http://shelf.test${shellBase}/f/`);
  let assigned = "", copied = "", replacements = 0;
  const handlers = new Map<string, (event: any) => unknown>();
  const node = (id: string) => ({ addEventListener: (name: string, fn: (event: any) => unknown) => handlers.set(`${id}:${name}`, fn) });
  const pathInput = { value: "/" };
  const controls = {
    route: { ...node("route"), dataset: { base: shellBase } },
    "folder-path": pathInput,
    revision: node("revision"),
    "copy-url": node("copy"),
    "frame-link": { href: "" },
  };
  const frame = { src: `http://shelf.test/frame/${ing.id}/`, contentWindow: {} };
  const location = {
    get href() { return outer.href; }, get origin() { return outer.origin; },
    get hash() { return outer.hash; }, get search() { return outer.search; },
    assign: (href: string) => { assigned = href; },
  };
  const shell = await (await app.request(outer.pathname)).text();
  runInNewContext(shell.match(/<script>([\s\S]*?)<\/script>/)![1]!, {
    document: { querySelector: () => frame, getElementById: (id: keyof typeof controls) => controls[id] },
    window: { addEventListener: (name: string, fn: (event: any) => unknown) => handlers.set(name, fn) },
    history: { state: null, replaceState: (state: unknown, unused: string, href: string) => { replacements++; outer = new URL(href, outer); } },
    location, URL, navigator: { clipboard: { writeText: async (href: string) => { copied = href; } } }, setTimeout() {},
  });
  const report = (url: string, source = frame.contentWindow) => handlers.get("message")!({ source, origin: "null", data: { type: "serve-mcp:location", href: url } });
  // A live app route: no generated file or permalink is involved.
  report(`http://shelf.test/frame/${ing.id}/#/stream/shapes`);
  assert.equal(outer.pathname + outer.hash, `${shellBase}/f/#/stream/shapes`);
  assert.equal(pathInput.value, "/#/stream/shapes");
  const refreshed = await (await app.request(outer.pathname + outer.search)).text();
  assert.match(refreshed, new RegExp(`src="/frame/${ing.id}/"`));
  assert.match(refreshed, /frame.src \+= location.hash/);
  // A normal document navigation, then a query and an anchor in that document.
  report(`http://shelf.test/frame/${ing.id}/docs/guide.html?mode=wide#terms`);
  assert.equal(outer.href, `http://shelf.test${shellBase}/f/docs/guide.html?mode=wide#terms`);
  assert.equal(pathInput.value, "/docs/guide.html?mode=wide#terms");
  assert.equal(controls["frame-link"].href, `/frame/${ing.id}/docs/guide.html?mode=wide#terms`);
  const reloadedDocument = await (await app.request(outer.pathname + outer.search)).text();
  assert.match(reloadedDocument, new RegExp(`src="/frame/${ing.id}/docs/guide.html\\?mode=wide"`));
  const actualFrame = await app.request(`/frame/${ing.id}/docs/guide.html?mode=wide`);
  assert.match(await actualFrame.text(), /<script src="\/vendor\/navigation.js"><\/script>/);
  assert.match(actualFrame.headers.get("content-security-policy")!, /; sandbox .*allow-scripts/);
  await handlers.get("copy:click")!({ currentTarget: {} });
  assert.equal(copied, outer.href);
  handlers.get("revision:change")!({ target: { selectedOptions: [{ dataset: { base: "/p/app" } }] } });
  assert.equal(assigned, "/p/app/f/docs/guide.html?mode=wide#terms");
  // Back/Forward reports replace the reflected URL; they never push extra entries.
  report(`http://shelf.test/frame/${ing.id}/#/stream/shapes`);
  assert.equal(outer.hash, "#/stream/shapes");
  const count = replacements;
  report(`http://shelf.test/frame/${ing.id}/#/stream/shapes`);
  report(`http://shelf.test/frame/${ing.id}/#/forged`, {});
  report("http://shelf.test/frame/art_other/#/forged");
  report(`http://evil.test/frame/${ing.id}/#/forged`);
  report("javascript:alert(1)");
  handlers.get("message")!({ source: frame.contentWindow, data: null });
  assert.equal(replacements, count);
  assert.equal(controls["frame-link"].href, `/frame/${ing.id}/#/stream/shapes`);
  assert.equal(outer.hash, "#/stream/shapes");
  const root = await (await app.request(`/frame/${ing.id}/`)).text();
  assert.ok(root.indexOf('/vendor/navigation.js') < root.indexOf('app()'), "bridge must observe early app redirects");
  assert.equal(await (await app.request('/vendor/navigation.js')).text(), FRAME_NAVIGATION_JS);
  deps.config.stripScripts = true;
  assert.doesNotMatch(await (await app.request(`/frame/${ing.id}/`)).text(), /navigation\.js/);
  assert.doesNotMatch(await (await app.request(`/frame/${ing.id}/docs/`)).text(), /navigation\.js/);
});

test("bridge insertion preserves doctypes and supports HTML fragments", () => {
  assert.match(withNavigationBridge('<!DOCTYPE html><p>hello'), /^<!DOCTYPE html><script/);
  assert.match(withNavigationBridge('<p>hello'), /^<script/);
  assert.match(withNavigationBridge('<html><HEAD lang="en"></HEAD></html>'), /<HEAD lang="en"><script/);
});
