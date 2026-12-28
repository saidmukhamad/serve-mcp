import { publicationMenu, MENU_CSS, MENU_SCRIPT } from "./publication-menu.ts";
import { publicationPath as previewPath } from "./registry.ts";
import os from "node:os";
import path from "node:path";
import type { Artifact, Publication, Publisher, SourceContext } from "./types.ts";
import { escapeHtml, htmlDoc } from "./render.ts";

export const UI_CSS = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body { margin: 0; font: 15px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
         background: light-dark(#f7f7f9, #101014); color: light-dark(#1a1a1e, #e8e8ec); }
  a { color: light-dark(#0b62d6, #7ab8ff); text-decoration: none; }
  header.bar { display: flex; align-items: center; gap: 0.9rem; padding: 0.65rem 1.1rem;
               background: light-dark(#ffffff, #17171c); border-bottom: 1px solid light-dark(#e4e4ea, #26262e);
               position: sticky; top: 0; }
  header.bar h1 { font-size: 1rem; margin: 0; font-weight: 600; min-width: 0;
                  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .badge { font-size: 0.72rem; padding: 0.1rem 0.5rem; border-radius: 99px; text-transform: uppercase;
           letter-spacing: 0.04em; background: light-dark(#eceff4, #26262e); color: light-dark(#4a4a55, #a8a8b2); }
  .badge.live { background: light-dark(#e7f7ec, #16281c); color: light-dark(#1a7f37, #4ec97a); }
  .muted { color: light-dark(#777782, #8b8b96); font-size: 0.85rem; }
  .spacer { flex: 1; }
  .btn { font-size: 0.82rem; padding: 0.25rem 0.7rem; border-radius: 6px; border: 1px solid light-dark(#d8d8e0, #33333c);
         background: light-dark(#fff, #1d1d23); color: inherit; cursor: pointer; }
  main.gallery { max-width: 60rem; margin: 0 auto; padding: 1.4rem 1.1rem 4rem; }
  form.search input { width: 100%; padding: 0.55rem 0.9rem; border-radius: 8px; font: inherit;
                      font-size: 16px; /* <16px makes iOS zoom on focus */
                      border: 1px solid light-dark(#d8d8e0, #33333c); background: light-dark(#fff, #17171c); color: inherit; }
  .card { position: relative; display: flex; align-items: center; gap: 0.8rem; padding: 0.85rem 1rem;
          margin-top: 0.7rem; background: light-dark(#ffffff, #17171c);
          border: 1px solid light-dark(#e4e4ea, #26262e); border-radius: 10px; }
  .card:hover { border-color: light-dark(#0b62d6, #7ab8ff); }
  .card a.cover { position: absolute; inset: 0; z-index: 1; border-radius: 10px; }
  .card .title { font-weight: 600; color: light-dark(#0b62d6, #7ab8ff); }
  .card .desc { font-size: 0.85rem; color: light-dark(#666670, #9a9aa4); }
  .card .side { position: relative; z-index: 2; display: flex; align-items: center; gap: 0.8rem;
                margin-left: auto; flex-shrink: 0; }
  .card .prov { position: relative; z-index: 2; width: fit-content; }
  .tag { font-size: 0.78rem; color: light-dark(#0b62d6, #7ab8ff); }
  .branch { color: light-dark(#2da44e, #57d364); }
  details.menu { position: relative; }
  details.menu summary { list-style: none; cursor: pointer; padding: 0.1rem 0.6rem; border-radius: 6px;
                         border: 1px solid light-dark(#d8d8e0, #33333c); background: light-dark(#fff, #1d1d23);
                         font-size: 0.95rem; line-height: 1.4; }
  details.menu summary::-webkit-details-marker { display: none; }
  details.menu[open] summary { border-color: light-dark(#0b62d6, #7ab8ff); }
  .menu-items { position: absolute; right: 0; top: calc(100% + 4px); min-width: 7rem; z-index: 3;
                display: flex; flex-direction: column; overflow: hidden;
                background: light-dark(#ffffff, #1d1d23); border: 1px solid light-dark(#d8d8e0, #33333c);
                border-radius: 8px; box-shadow: 0 6px 20px rgba(0,0,0,0.12); }
  .menu-items a, .menu-items button { padding: 0.45rem 0.85rem; text-align: left; background: none;
                                      border: 0; font: inherit; color: inherit; cursor: pointer; }
  .menu-items a:hover, .menu-items button:hover { background: light-dark(#f2f2f6, #26262e); }
  .menu-items .danger { color: light-dark(#c93c3c, #ff7a7a); }
  h2.section { font-size: 0.8rem; text-transform: uppercase; letter-spacing: 0.06em;
               color: light-dark(#8a8a94, #77777f); margin: 1.6rem 0 0.2rem; }
  body.shell { display: flex; flex-direction: column; height: 100vh; height: 100dvh; }
  .shell header.bar { flex-wrap: nowrap; gap: 0.5rem; padding: 0.35rem 0.7rem; flex-shrink: 0; }
  .shell header.bar h1 { flex: 1; font-size: 0.9rem; }
  .shell .parent { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 30vw; font-size: .9rem; }
  .shell .parent:hover { text-decoration: underline; }
  .shell header.bar > :not(h1) { flex-shrink: 0; }
  .revision-select { max-width: 10rem; font: inherit; font-size: 0.82rem; }
  .revision-picker { display: inline-flex; position: relative; }
  .revision-picker .compact { display: none; }
  .preview-info { overflow-y:auto; max-height:calc(100dvh - 3.5rem); min-width:min(16rem,90vw); max-width: min(28rem, 90vw); padding: 0.7rem; font-size: 0.82rem; }
  .preview-info p { margin: 0.3rem 0; overflow-wrap: anywhere; }
  .preview-info:has(.session) { width:max-content }
  .preview-info .session { display:flex; gap:.45rem; align-items:center; white-space:nowrap }
  .session code { min-width:0; overflow:hidden; white-space:nowrap; text-overflow:ellipsis; user-select:all }
  .session #copy-session { flex:none; padding:.2rem .4rem; border-radius:4px; font-size:1rem; line-height:1.3 }
  .shell header.bar > .route-bar { display: flex; flex: 0 1 20ch; min-width: 4rem; margin: 0; }
  .route-bar input { width: 100%; min-width: 0; font: 0.8rem ui-monospace, SFMono-Regular, Menlo, monospace;
                     padding: 0.25rem 0.4rem; border: 1px solid transparent; text-overflow: ellipsis;
                     border-radius: 5px; background: transparent; color: inherit; }
  .route-bar input:hover, .route-bar input:focus { border-color: light-dark(#d8d8e0, #33333c);
                                                 background: light-dark(#fff, #17171c); }
  iframe.preview { display: block; width: 100%; flex: 1; min-height: 0; border: 0;
                   background: light-dark(#fff, #16161a); }
  code { background: light-dark(#f0f0f3, #26262e); padding: 0.05em 0.35em; border-radius: 4px;
         font: 0.92em ui-monospace, SFMono-Regular, Menlo, monospace; }
  .prov { font-size: 0.78rem; color: light-dark(#8a8a94, #77777f); }
  .empty { text-align: center; padding: 4rem 0; }
  @media (max-width: 640px) {
    header.bar { flex-wrap: wrap; gap: 0.55rem; padding: 0.55rem 0.8rem; }
    main.gallery { padding: 1rem 0.8rem 4rem; }
    .card { flex-wrap: wrap; padding: 0.75rem 0.85rem; }
    .card .side { margin-left: 0; width: 100%; justify-content: flex-start;
                  flex-wrap: wrap; flex-shrink: 1; row-gap: 0.3rem; }
    /* Keep the native menu and accessible option names, including Latest. */
    .revision-picker .revision-select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; font-size: 16px; }
    .revision-picker .compact { display: inline-flex; align-items: center; gap: .55rem; line-height: 1.35; pointer-events: none; }
    .revision-picker .compact::after { content: ''; width: .34rem; height: .34rem; border: solid currentColor;
                                       border-width: 0 1.5px 1.5px 0; transform: translateY(-1px) rotate(45deg); }
    .revision-select:focus-visible + .compact { outline: 2px solid Highlight; outline-offset: 1px; }
    .shell header.bar > .route-bar { flex:0 1 18vw; min-width:2rem }
    .shell header.bar:has(.route-bar:focus-within) h1 {display:none}
    .shell header.bar > .route-bar:focus-within {flex:1}
    .shell .route-bar input { font-size: 16px; }
    .shell .live { display: none; }
    .shell .parent span, .shell .divider { display: none; }
    .shell header.bar { gap: 0.35rem; }
    .shell header.bar .btn { padding: 0.25rem 0.45rem; }
  }
  @media (pointer: coarse) {
    details.menu summary { padding: 0.35rem 0.85rem; }
    .menu-items a, .menu-items button { padding: 0.7rem 1rem; }
    .btn { padding: 0.45rem 0.9rem; }
  }
`;

function page(title: string, body: string, bodyAttrs = ""): string {
  return htmlDoc(title, UI_CSS, body, bodyAttrs);
}

function tildify(p: string): string {
  const home = os.homedir();
  return p.startsWith(home) ? `~${p.slice(home.length)}` : p;
}

/** git@github.com:user/repo.git and https URLs both display as github.com/user/repo */
function shortRemote(url: string): string {
  return url
    .replace(/^\w+:\/\//, "")
    .replace(/^git@/, "")
    .replace(":", "/")
    .replace(/\.git$/, "");
}

export function publisherLabel(p: Publisher): string {
  const name = { codex: "Codex", claude: "Claude Code", agy: "Antigravity" }[p.agent];
  return p.model ? name + " · " + p.model : name;
}

// fish-prompt style: ~/code/serve-mcp/ (main) · github.com/user/repo
function provenanceBits(context: SourceContext | undefined): string[] {
  if (!context) return [];
  const bits: string[] = [];
  if (context.publisher) bits.push(escapeHtml(publisherLabel(context.publisher)));
  const raw = context.path ?? context.cwd;
  const branch = context.git?.branch
    ? ` <span class="branch">(${escapeHtml(context.git.branch)})</span>`
    : "";
  if (raw) {
    const isFile = /\.[^/.]+$/.test(path.basename(raw));
    const dir = tildify(isFile ? path.dirname(raw) : raw).replace(/\/?$/, "/");
    bits.push(`<code>${escapeHtml(dir)}</code>${branch}`);
  } else if (branch) {
    bits.push(branch.trim());
  }
  if (context.git?.remote) {
    const short = shortRemote(context.git.remote);
    bits.push(`<a href="https://${escapeHtml(short)}" target="_blank" rel="noopener">${escapeHtml(short)}</a>`);
  }
  return bits;
}

export function relTime(iso: string): string {
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

// With topBase (<preview>/r/<artifact>/f) links navigate the top window, so the address bar
// tracks the folder position and reload/share lands on the same place.
export function listingHtml(
  rel: string,
  entries: { name: string; isDir: boolean; sizeBytes: number }[],
  topBase?: string
): string {
  const prefix = rel.split("/").filter(Boolean).map(part => encodeURIComponent(part) + "/").join("");
  const link = (href: string, label: string) =>
    topBase !== undefined
      ? `<a target="_top" href="${escapeHtml(href)}">${label}</a>`
      : `<a href="${escapeHtml(href)}">${label}</a>`;
  const parent = prefix.replace(/[^/]+\/$/, "");
  const up =
    prefix === ""
      ? ""
      : `<li>${link(topBase !== undefined ? `${topBase}/${parent}` : "../", "../")}</li>`;
  const items = entries
    .map((e) => {
      const segment = encodeURIComponent(e.name) + (e.isDir ? "/" : "");
      const href = topBase !== undefined ? `${topBase}/${prefix}${segment}` : segment;
      const size = e.isDir ? "" : `<span class="size">${formatSize(e.sizeBytes)}</span>`;
      return `<li>${size}${link(href, `${escapeHtml(e.name)}${e.isDir ? "/" : ""}`)}</li>`;
    })
    .join("\n");
  return `<ul class="listing">${up}${items}</ul>`;
}

export function galleryPage(pubs: Publication[], q?: string, nextCursor?: string): string {
  const pinned = pubs.filter((p) => p.pinned);
  const rest = pubs.filter((p) => !p.pinned);
  const card = (p: Publication) => {
    const description = p.kind === "project"
      ? `${p.memberCount} publication${p.memberCount === 1 ? "" : "s"}` + (p.liveCount ? ` · ${p.liveCount} live` : "")
      : p.description;
    const meta = [
      ...provenanceBits(p.context),
      p.tags.map((t) => `<span class="tag">#${escapeHtml(t)}</span>`).join(" "),
    ]
      .filter(Boolean)
      .join(" · ");
    return `
    <div class="card">
      <a class="cover" href="${escapeHtml(previewPath(p))}" aria-label="Open ${escapeHtml(p.title)}"></a>
      <div style="min-width:0">
        <span class="title">${escapeHtml(p.title)}</span>
        ${description ? `<div class="desc">${escapeHtml(description)}</div>` : ""}
        ${meta ? `<div class="prov">${meta}</div>` : ""}
      </div>
      <div class="side">
        ${p.live ? `<span class="badge live" title="serves from the source path — edits show">live</span>` : ""}
        <span class="badge">${escapeHtml(p.kind ?? "")}</span>
        <span class="muted" title="${escapeHtml(p.updatedAt)}">${p.revision} rev · ${relTime(p.updatedAt)}</span>
        ${publicationMenu(p)}
      </div>
    </div>`;
  };
  const section = (label: string, items: Publication[]) =>
    items.length ? `<h2 class="section">${label}</h2>${items.map(card).join("\n")}` : "";
  const body = `
  <header class="bar"><h1>serve-mcp · artifact shelf</h1><div class="spacer"></div>
    <span class="muted">${pubs.length} publication${pubs.length === 1 ? "" : "s"}</span></header>
  <main class="gallery">
    <form class="search" method="get" action="/"><input name="q" placeholder="Search artifacts…" value="${escapeHtml(q ?? "")}"></form>
    ${pubs.length === 0 ? `<div class="empty muted">${q ? "No matching publications." : "Nothing published yet. Agents publish with the <code>artifact_publish</code> MCP tool."}</div>` : ""}
    ${pinned.length ? section("Pinned", pinned) + section("Recent", rest) : rest.map(card).join("\n")}
    ${nextCursor ? `<a class="btn" href="/?cursor=${nextCursor}&amp;q=${encodeURIComponent(q ?? "")}">More publications →</a>` : ""}
  </main>
  <script>${MENU_SCRIPT}</script>`;
  return htmlDoc("serve-mcp · artifact shelf", UI_CSS + MENU_CSS, body);
}

export function revisionPicker(label: string, options: string, selected: number): string {
  return `<span class="revision-picker">
    <select id="revision" class="btn revision-select" aria-label="${escapeHtml(label)}">${options}</select>
    <span class="btn compact" aria-hidden="true">r${selected}</span>
  </span>`;
}

export const COPY_URL_SCRIPT = `
    async function copyText(button, text) {
      try {
        if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
        else {
          const input = document.createElement('textarea');
          input.value = text;
          document.body.append(input);
          input.select();
          const copied = document.execCommand('copy');
          input.remove();
          if (!copied) throw new Error('copy failed');
        }
        button.textContent = '✓';
      } catch { button.textContent = '!'; }
      setTimeout(() => button.textContent = '⧉', 1200);
    }
    document.getElementById('copy-url').addEventListener('click', event => copyText(event.currentTarget, location.href));
    document.getElementById('copy-session')?.addEventListener('click', event =>
      copyText(event.currentTarget, event.currentTarget.dataset.command));
`;

export function shortTitle(title: string, project: string) {
  const prefix = project + " · ", suffix = " · " + project;
  const value = title.toLowerCase();
  if (value.startsWith(prefix.toLowerCase())) return title.slice(prefix.length) || title;
  if (value.endsWith(suffix.toLowerCase())) return title.slice(0, -suffix.length) || title;
  return title;
}

export function shellPage(
  pub: Publication,
  artifact: Artifact,
  sandbox: string,
  opts: { isRevision?: boolean; subpath?: string; search?: string; session?: { id: string; command: string } } = {}
): string {
  const folder = artifact.kind === "static-folder";
  const publicationPath = previewPath(pub);
  const revisionPath = (id: string) => `${publicationPath}/r/${encodeURIComponent(id)}`;
  const shellBase = opts.isRevision ? revisionPath(artifact.id) : publicationPath;
  const suffix = (opts.subpath !== undefined ? `/f/${opts.subpath}` : "") + (opts.search ?? "");
  const frameSrc = `/frame/${artifact.id}${folder ? `/${opts.subpath ?? ""}` : ""}${opts.search ?? ""}`;
  const revisionOptions = [
    `<option data-base="${escapeHtml(publicationPath)}" value="${escapeHtml(publicationPath + suffix)}"${!opts.isRevision ? " selected" : ""}>Latest · r${pub.revisions.length}</option>`,
    ...pub.revisions.map((id, i) =>
      `<option data-base="${escapeHtml(revisionPath(id))}" value="${escapeHtml(revisionPath(id) + suffix)}"${opts.isRevision && id === artifact.id ? " selected" : ""}>r${i + 1}</option>`
    ).reverse(),
  ].join("");
  const info = [
    `<p><strong>${escapeHtml(pub.title)}</strong></p>`,
    `<p>${escapeHtml(artifact.kind)} · ${relTime(artifact.createdAt)}</p>`,
    pub.project ? `<a href="/p/${escapeHtml(pub.project)}">Project · ${escapeHtml(pub.project)}</a>` : "",
    pub.description ? `<p>${escapeHtml(pub.description)}</p>` : "",
    ...provenanceBits(artifact.context).map((bit) => `<p>${bit}</p>`),
    opts.session ? `<p class="session"><span>Session</span>
      <code id="session-id" title="${escapeHtml(opts.session.id)}">${escapeHtml(opts.session.id)}</code>
      <button id="copy-session" data-command="${escapeHtml(opts.session.command)}"
        title="Copy resume command" aria-label="Copy resume command">⧉</button></p>` : "",
    `<a href="/raw/${escapeHtml(artifact.id)}">Raw</a>`,
  ].join("");
  const body = `
  <header class="bar">
    ${pub.project
      ? `<a class="parent" href="/p/${escapeHtml(pub.project)}" title="Back to ${escapeHtml(pub.project)}" aria-label="Back to project ${escapeHtml(pub.project)}">←<span> ${escapeHtml(pub.project)}</span></a>
         <span class="divider muted" aria-hidden="true">/</span>`
      : '<a href="/" title="back to shelf" aria-label="Back to shelf">←</a>'}
    <h1 title="${escapeHtml(pub.title)}">${escapeHtml(pub.project ? shortTitle(pub.title, pub.project) : pub.title)}</h1>
    ${artifact.live ? `<span class="badge live" title="serves from the source path — edits show">live</span>` : ""}
    ${pub.revisions.length > 1 || opts.isRevision ? revisionPicker("Revision", revisionOptions, pub.revisions.indexOf(artifact.id) + 1) : ""}
  ${folder ? `<form id="route" class="route-bar" data-base="${escapeHtml(shellBase)}">
    <input id="folder-path" aria-label="Folder path" title="Edit path and press Enter to open" value="${escapeHtml(`/${opts.subpath ?? ""}${opts.search ?? ""}`)}" spellcheck="false" autocomplete="off">
  </form>` : ""}
    <button id="copy-url" class="btn" title="Copy URL" aria-label="Copy URL">⧉</button>
    <details class="menu"><summary aria-label="Preview details" title="Preview details">⋯</summary>
      <div class="menu-items preview-info">${info}</div>
    </details>
  </header>
  <iframe class="preview" title="${escapeHtml(pub.title)}" sandbox="${sandbox}" src="${escapeHtml(frameSrc)}"></iframe>
  <script>
    const frame = document.querySelector('iframe.preview');
    const route = document.getElementById('route');
    const pathInput = document.getElementById('folder-path');
    let currentPath = pathInput?.value ?? '';
    const frameUrl = new URL(frame.src, location.href);
    const framePrefix = frameUrl.pathname.split('/').slice(0, 3).join('/') + '/';
    // The sandbox has an opaque origin: validate the sending window and the
    // artifact's URL namespace rather than trusting an origin of "null".
    window.addEventListener('message', (event) => {
      if (!route || event.source !== frame.contentWindow || event.data?.type !== 'serve-mcp:location' || typeof event.data.href !== 'string') return;
      let url;
      try { url = new URL(event.data.href); } catch { return; }
      if (url.origin !== location.origin || !url.pathname.startsWith(framePrefix)) return;
      const path = '/' + url.pathname.slice(framePrefix.length) + url.search + url.hash;
      const href = route.dataset.base + (${!!pub.project} && url.pathname === framePrefix
        ? url.search + url.hash : '/f' + path);
      if (new URL(href, location.origin).href !== location.href) history.replaceState(history.state, '', href);
      pathInput.value = path;
      currentPath = path;
    });
    if (location.hash) {
      frame.src += location.hash;
      if (pathInput) pathInput.value += location.hash;
      currentPath = pathInput?.value ?? '';
    }
    document.getElementById('revision')?.addEventListener('change', (event) => {
      const base = event.target.selectedOptions[0].dataset.base;
      location.assign(base + (route ? '/f' + currentPath : location.search + location.hash));
    });
    route?.addEventListener('submit', (event) => {
      event.preventDefault();
      const value = pathInput.value.trim();
      // Treat the input as a path within this publication, including ?query/#hash.
      const target = new URL(value.startsWith('/') ? value : '/' + value, location.origin);
      if (target.origin !== location.origin) return;
      location.assign(route.dataset.base + '/f' + target.pathname + target.search + target.hash);
    });
    ${COPY_URL_SCRIPT}
  </script>`;
  return page(pub.title, body, 'class="shell"');
}
