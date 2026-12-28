import type { Publisher, Artifact, ProjectMember, Publication } from "./types.ts";
import { publicationPath, type Registry } from "./registry.ts";
import { escapeHtml as esc, htmlDoc } from "./render.ts";
import { publicationMenu, MENU_CSS, MENU_SCRIPT } from "./publication-menu.ts";
import { publisherLabel, UI_CSS, COPY_URL_SCRIPT, relTime, revisionPicker, shortTitle } from "./ui.ts";

type View = ReturnType<Registry["projectView"]>;

function typeName(member: ProjectMember): string {
  const names: Partial<Record<ProjectMember["kind"], string>> = {
    "static-folder": "Site",
    markdown: "Markdown",
    image: "Image",
    text: "Text",
    binary: "File",
  };
  if (member.kind === "binary" || member.kind === "text") {
    const ext = member.filename.match(/\.([\w]{1,8})$/)?.[1];
    if (ext) return ext.toUpperCase();
  }
  return names[member.kind] ?? member.kind.toUpperCase();
}

// Pinned sites get a miniature browser, documents a stack of pages.
function illustration(site: boolean) {
  return `<svg class="art" viewBox="0 0 128 100" fill="none" aria-hidden="true">
    <g transform="rotate(${site ? 8 : -8} 64 50)">
    ${
      site
        ? `<rect x="14" y="23" width="100" height="70" rx="8" fill="#326bd5" opacity=".22"/>
      <rect x="10" y="13" width="100" height="70" rx="8" fill="#72a5ff" stroke="#5288e3"/>
      <circle cx="19" cy="21" r="2" fill="#fff"/><circle cx="26" cy="21" r="2" fill="#fff"/><circle cx="33" cy="21" r="2" fill="#fff"/>
      <rect x="15" y="28" width="90" height="50" rx="4" fill="#eef6ff"/>
      <rect x="21" y="34" width="26" height="38" rx="3" fill="#c6ddff"/>
      <path d="M56 39h37M56 48h25M56 57h35M56 66h18" stroke="#679df1" stroke-width="4" stroke-linecap="round"/>
      <path d="M77 55l27 10-12 4-5 12z" fill="#2558b9" stroke="#fff" stroke-width="1.5"/>`
        : `<rect x="37" y="16" width="64" height="78" rx="7" fill="#119984" opacity=".22" transform="rotate(16 69 55)"/>
      <rect x="30" y="13" width="64" height="78" rx="7" fill="#62c9b9" transform="rotate(8 62 52)"/>
      <path d="M32 9h43l13 14v56q0 7-7 7H32q-7 0-7-7V16q0-7 7-7Z" fill="#e1fff8" stroke="#47b7a7" stroke-width="1.5"/>
      <path d="M74 9v15h14" fill="#8fdfcf"/>
      <path d="M37 27h23M37 38h38M37 48h30M37 58h35M37 68h24" stroke="#35a896" stroke-width="4" stroke-linecap="round"/>`
    }
    </g></svg>`;
}

function memberCard(member: ProjectMember, project: Publication, segment: string | null | undefined, historical: boolean, publisher?: Publisher) {
  const { slug, kind, live, revision, updatedAt, artifactId, pinned } = member;
  const title = shortTitle(member.title, project.title);
  const type = typeName(member);
  const available = segment !== undefined;
  const href = publicationPath({ slug, project: project.slug, projectSegment: segment ?? undefined }) +
    (historical ? "/r/" + encodeURIComponent(artifactId) : "");
  const site = kind === "static-folder" || kind === "html";
  const icon = site ? "M3 5h18v14H3ZM3 10h18M6 7.5h.2M9 7.5h.2M7 14h10" : "M6 3h8l5 5v13H6ZM14 3v6h5M9 13h7M9 17h5";
  const menu = publicationMenu({
    id: member.publicationId,
    slug,
    title,
    kind,
    latestArtifactId: artifactId,
    project: project.slug,
    projectPinned: pinned,
  });
  return `<div class="card${available ? "" : " absent"}" data-format="${esc(type)}" data-pinned="${pinned}"
    data-query="${esc([slug, member.title, member.description ?? "", type].join(" ").toLowerCase())}">
    ${available ? `<a class="cover" href="${esc(href)}" aria-label="Open ${esc(title)}"></a>` : ""}
    <svg class="icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
       stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icon}"/></svg>
    ${pinned ? illustration(site) : ""}
    <div class="copy"><span class="member-title">${esc(title)}</span>
      ${publisher ? `<div class="prov">${esc(publisherLabel(publisher))}</div>` : ""}
      ${pinned && member.description ? `<div class="note">${esc(member.description)}</div>` : ""}
    </div>
    <div class="side">
      ${
        !available
          ? '<span class="unavailable">Unavailable</span>'
          : live
            ? '<span class="badge live" title="The live source may change on disk">live</span>'
            : ""
      }
      <span class="format">${esc(type)}</span>
      <span class="age" title="${esc(updatedAt)}">${revision} rev · ${relTime(updatedAt)}</span>
      ${historical || !available ? "" : menu}
    </div>
  </div>`;
}

export function projectPage(pub: Publication, artifact: Artifact, view: View, historical: boolean) {
  const { manifest, repository, history, routes } = view;
  const members = manifest.members;
  const path = "/p/" + encodeURIComponent(pub.slug);
  const revisionPath = (id: string) => path + "/r/" + encodeURIComponent(id);
  const versions = history.map((entry, i) => ({ ...entry, n: i + 1 })).reverse();
  const options = versions
    .map(
      (v) =>
        `<option value="${revisionPath(v.id)}"${historical && v.id === artifact.id ? " selected" : ""}>r${v.n}</option>`
    )
    .join("");
  const changes = versions
    .map(
      (v) =>
        `<a href="${revisionPath(v.id)}"><strong>r${v.n}</strong><span>${esc(v.change)}
      <time datetime="${esc(v.createdAt)}">${esc(v.createdAt.replace("T", " ").slice(0, 19))} UTC</time></span></a>`
    )
    .join("");
  const types = [...new Set(members.map(typeName))]
    .sort()
    .map((type) => `<option>${esc(type)}</option>`)
    .join("");
  const render = (m: ProjectMember) => memberCard(m, pub, routes.get(m.artifactId), historical, view.publishers.get(m.artifactId));
  const pins = members
    .filter((m) => m.pinned)
    .map(render)
    .join("");
  const live = members.filter((m) => m.live).length;
  const count = members.length;
  const body = `<main class="gallery">
    <div class="top">
      <a href="/" class="back">← Artifact shelf</a><div class="spacer"></div>
      ${
        history.length > 1 || historical
          ? revisionPicker(
              "Project revision",
              `<option value="${path}"${!historical ? " selected" : ""}>Latest · r${history.length}</option>${options}`,
              history.findIndex((entry) => entry.id === artifact.id) + 1
            )
          : "<span>r1</span>"
      }
      <span class="when" title="${esc(artifact.createdAt)}">${relTime(artifact.createdAt)}</span>
      <button id="copy-url" class="btn" title="Copy URL" aria-label="Copy URL">⧉</button>
      <details class="menu"><summary aria-label="Project details">⋯</summary>
        <div class="menu-items">
          <a href="/raw/${esc(artifact.id)}">Raw</a>
          <a href="#history">Revision history</a>
        </div>
      </details>
    </div>
    <h1>${esc(pub.title)}</h1>
    <div class="facts">
      <span>${count} publication${count === 1 ? "" : "s"}</span>
      ${live ? `<span class="live-count">● ${live} live</span>` : ""}
      ${repository ? `<a href="https://github.com/${esc(repository)}" rel="noopener" target="_blank">${esc(repository)} ↗</a>` : ""}
    </div>
    ${historical ? `<p class="past">${esc(manifest.change)} · <a href="${path}">Back to latest</a></p>` : ""}
    <section class="featured"${pins ? "" : " hidden"}>
      <h2><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m15 3 6 6-4 1-4 5-1 5-8-8 5-1 5-4zM8 16l-5 5"/></svg>Pinned</h2>
      <div class="pin-grid">${pins}</div>
    </section>
    <div class="search"${count ? "" : " hidden"}>
      <svg width="17" height="17" viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="2" aria-hidden="true"><circle cx="10.5" cy="10.5" r="7"/><path d="M16 16l5 5"/></svg>
      <input id="query" type="search" aria-label="Search in ${esc(pub.title)}" placeholder="Search in ${esc(pub.title)}…" autocomplete="off">
      <select id="type" aria-label="Filter by file type"><option value="">All types</option>${types}</select>
    </div>
    <section class="rows" aria-label="Publications"${members.every((m) => m.pinned) ? " hidden" : ""}>
      ${members
        .filter((m) => !m.pinned)
        .map(render)
        .join("")}
    </section>
    <p class="empty muted" role="status"${count ? " hidden" : ""}>${count ? "No matching publications." : "This project is empty. Use ⋯ on a shelf card to add a publication."}</p>
  </main>
  <dialog aria-labelledby="history-title">
    <div class="dialog-head"><h2 id="history-title">Revision history</h2><form method="dialog"><button class="btn">Close</button></form></div>
    <div class="changes">${changes}</div>
  </dialog>
  <script>${MENU_SCRIPT}
    ${COPY_URL_SCRIPT}
    document.querySelector('#revision')?.addEventListener('change',e=>location.assign(e.target.value));
    const dialog=document.querySelector('dialog');
    function openHistory(){
      if(location.hash==='#history' && !dialog.open){closeOthers();dialog.showModal();}
      else if(location.hash!=='#history' && dialog.open) dialog.close();
    }
    dialog.addEventListener('close',()=>{if(location.hash==='#history') history.replaceState(null,'',location.pathname+location.search);});
    window.addEventListener('hashchange',openHistory);
    openHistory();
    const search=document.querySelector('#query'),filter=document.querySelector('#type');
    const hint=search.placeholder;
    const narrow=window.matchMedia('(max-width:560px)');
    const fit=()=>{ search.placeholder=narrow.matches?'Search project…':hint; };
    narrow.addEventListener('change',fit);
    fit();
    const pins=document.querySelector('.pin-grid'), rows=document.querySelector('.rows');
    const cards=Array.from(document.querySelectorAll('.card'));
    function filterMembers(){
      const q=search.value.toLowerCase().trim();
      closeOthers();
      for(const card of cards){
        const inPins=!q && !filter.value && card.dataset.pinned==='true';
        card.hidden=!card.dataset.query.includes(q) || (!!filter.value && card.dataset.format!==filter.value);
        (inPins ? pins : rows).append(card);
      }
      document.querySelector('.featured').hidden=!pins.childElementCount;
      rows.hidden=!rows.querySelector('.card:not([hidden])');
      document.querySelector('.empty').hidden=!!pins.childElementCount||!rows.hidden;
    }
    search.addEventListener('input',filterMembers);
    filter.addEventListener('change',filterMembers);
  </script>`;
  return htmlDoc(pub.title, UI_CSS + MENU_CSS + PROJECT_CSS, body, 'class="project-page"');
}

const PROJECT_CSS = `
  body { --subtle:light-dark(#626676,#aaaeba); --edge:light-dark(#e1e3e9,#2d2e37);
    --panel:light-dark(white,#17171c); --active:light-dark(#0b62d6,#7ab8ff);
    --soft:light-dark(#f6f9fc,#1c1e26); background:light-dark(#f8f9fb,#101014) }
  main.gallery { max-width:62rem;padding-top:1rem }
  .top,.facts,.dialog-head { display:flex;align-items:center;gap:.55rem;font-size:.86rem;color:var(--subtle) }
  .top { gap:.45rem;white-space:nowrap;position:relative;z-index:7 }
  .top .back,.facts a { color:inherit }
  .top .back:hover,.facts a:hover { color:var(--active);text-decoration:underline }
  .top .menu-items { min-width:10rem;color:light-dark(#1a1a1e,#e8e8ec) }
  .top .revision-select {max-width:7rem}
  h1 { font-size:clamp(1.65rem,3.8vw,2.1rem);letter-spacing:-.04em;margin:.55rem 0 .22rem;line-height:1.2;font-weight:650;overflow-wrap:anywhere }
  .facts {flex-wrap:wrap;row-gap:.2rem;margin-bottom:1.35rem}
  .facts a {border-left:1px solid var(--edge);padding-left:.6rem;overflow-wrap:anywhere}
  .live-count {color:light-dark(#16753e,#62ce89)}
  .past {font-size:.87rem;color:var(--subtle);overflow-wrap:anywhere;margin-top:-.6rem}
  .past a {display:inline-block;white-space:nowrap}
  .featured {margin-bottom:1.3rem}
  .featured h2 {display:flex;align-items:center;gap:.35rem;color:var(--subtle);font-size:.84rem;font-weight:550;margin:0 0 .45rem}
  .pin-grid {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.8rem}
  .card {margin:0;gap:.75rem}
  .card .copy {min-width:0;flex:1}
  .member-title {display:block;font-weight:500;line-height:1.4;overflow-wrap:anywhere}
  .card:hover .member-title {color:var(--active)}
  .card .age,.card .format,.unavailable {color:var(--subtle);font-size:.79rem;white-space:nowrap;font-variant-numeric:tabular-nums}
  .card .badge.live {font-size:.65rem;line-height:1.45}
  .absent .member-title {color:var(--subtle)}
  .featured .card {min-height:145px;flex-direction:column;align-items:stretch;justify-content:space-between;
    padding:1rem 1.05rem .86rem;gap:.75rem;flex-wrap:nowrap; border-radius:12px;
    background:linear-gradient(112deg,var(--panel) 40%,light-dark(#eaf2ff,#172037));border-color:light-dark(#dae4f6,#2b3751)}
  .featured .card:not([data-format="Site"],[data-format="HTML"]) {
    background:linear-gradient(112deg,var(--panel) 40%,light-dark(#e7f7f3,#112a2c));border-color:light-dark(#cee8df,#244444)}
  .featured .card:hover,.featured .card:has(details[open]) {border-color:var(--active)}
  .featured .card:only-child {grid-column:1/-1;min-height:130px}
  .featured .member-title {font-size:1.07rem;letter-spacing:-.018em;font-weight:620;line-height:1.3;text-wrap:balance}
  .featured .copy {width:calc(100% - 112px)}
  .featured .side {width:100%;margin:0;gap:.6rem;flex-wrap:wrap}
  .featured .menu {margin-left:auto}
  .featured .menu summary {background:var(--panel)}
  .featured .icon,.rows .note,.rows .art {display:none}
  .art {width:115px;height:94px;position:absolute;top:8px;right:9px;pointer-events:none}
  .note {display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;font-size:.84rem;color:var(--subtle);margin-top:.3rem;line-height:1.45;overflow-wrap:anywhere}
  .search {display:flex;align-items:center;gap:.6rem;position:relative;margin-bottom:.75rem}
  .search svg {position:absolute;left:.79rem;color:var(--subtle);pointer-events:none}
  .search input,.search select {font:inherit;color:inherit;height:40px;border:1px solid var(--edge);border-radius:8px;background:var(--panel);min-width:0}
  .search input {flex:1;padding:.47rem .85rem .47rem 2.32rem}
  .search select {max-width:43%;padding:0 1.4rem 0 .8rem;font-size:.88rem}
  .rows {border:1px solid var(--edge);border-radius:11px;background:var(--panel)}
  .rows .card {flex-wrap:nowrap;padding:.67rem .9rem;border:none;border-radius:0;background:transparent}
  .rows .card:not([hidden]) ~ .card {border-top:1px solid var(--edge)}
  .rows .card:first-child {border-radius:10px 10px 0 0}
  .rows .card:last-child {border-radius:0 0 10px 10px}
  .rows .side {width:auto;margin-left:auto;flex-wrap:nowrap;flex-shrink:0;gap:.75rem}
  .rows .format {width:4.5rem;text-align:right}
  .rows .age {min-width:6.7rem;text-align:right}
  .rows summary {border-color:transparent;background:transparent}
  .rows .card:hover,.rows .card:has(details[open]) {background:var(--soft)}
  .rows .icon {flex:none;color:light-dark(#3477c9,#7fb9fd)}
  .rows [data-format="Markdown"] .icon {color:light-dark(#6969c3,#a7a5fb)}
  dialog {width:min(35rem,calc(100% - 2rem));border:1px solid var(--edge);border-radius:12px;overflow:hidden;padding:0;background:var(--panel);color:inherit}
  dialog::backdrop {background:#0b152d55}
  .dialog-head {justify-content:space-between;padding:.8rem 1rem;color:inherit}
  .dialog-head h2 {font-size:1.05rem;margin:0}
  .changes {max-height:60dvh;overflow-y:auto;overscroll-behavior:contain}
  .changes a {display:flex;gap:.9rem;align-items:baseline;border-top:1px solid var(--edge);padding:.8rem 1rem;color:inherit;overflow-wrap:anywhere}
  .changes a:hover {background:var(--soft)}
  .changes strong {color:var(--active);min-width:2rem}
  .changes time {display:block;font-size:.81rem;color:var(--subtle)}
  @media(max-width:720px) {
    .pin-grid {grid-template-columns:1fr;gap:.55rem}
    .featured {margin-bottom:1rem}
    .featured .card,.featured .card:only-child {min-height:0;padding:.85rem .92rem .72rem;gap:.6rem}
    .featured .copy {width:calc(100% - 92px)}
    .featured .member-title {font-size:1rem}
    .art {width:92px;height:78px;top:0;right:4px}
    .facts {margin-bottom:1rem;font-size:.81rem}
    .facts a {border:none;padding:0}
    .search input {font-size:16px}
    .search select {font-size:.84rem;padding:0 .4rem}
    .rows .card {display:grid;grid-template-columns:20px minmax(0,1fr) 36px;gap:.25rem .55rem;align-items:start;padding:.75rem .68rem}
    .rows .side {grid-column:2/4;grid-row:2;position:static;width:auto;margin:0;flex-wrap:wrap;padding-right:2.1rem;gap:.23rem .55rem}
    .rows .side .menu {position:absolute;right:.42rem;top:50%;transform:translateY(-50%);z-index:3}
    .rows .format,.rows .age {min-width:0;width:auto;font-size:.74rem;text-align:left}
  }
  @media(max-width:450px) {
    .top .when {display:none}
    .top .btn {padding:.25rem .4rem}
    .top {gap:.32rem;font-size:.81rem}
    .featured .age,.featured .format {font-size:.73rem}
  }
`;
