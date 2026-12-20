import type { Publication } from "./types.ts";
import { escapeHtml as esc } from "./render.ts";

type MenuItem = Pick<
  Publication,
  "id" | "title" | "slug" | "kind" | "project" | "projectPinned" | "latestArtifactId" | "memberCount"
>;

export function publicationMenu(item: MenuItem) {
  const { project, slug, title } = item;
  const collection = item.kind === "project";
  const nonempty = collection && !!item.memberCount;
  const actions = collection
    ? `<a href="/p/${esc(slug)}#history">Revision history</a>`
    : `${project ? `<button data-pin="${!item.projectPinned}">${item.projectPinned ? "Unpin from project" : "Pin in project"}</button>` : ""}
       <button data-pick>${project ? "Move to" : "Add to"} project…</button>
       ${project ? "<button data-detach>Remove from project</button>" : ""}`;
  return `<details class="menu">
    <summary aria-label="More actions for ${esc(title)}">⋯</summary>
    <div class="menu-items" data-slug="${esc(slug)}" data-project="${esc(project ?? "")}"
         data-id="${esc(item.id)}" data-current="${esc(item.latestArtifactId)}">
      <a href="/raw/${esc(item.latestArtifactId)}">Raw</a>
      ${actions}
      <button class="danger" data-del="${esc(slug)}"${nonempty ? ' disabled title="Move members out of this project first"' : ""}>Delete</button>
    </div>
  </details>`;
}

export const MENU_CSS = `
  [hidden] { display:none !important }
  .card .prov, .card .title, .card .desc { overflow-wrap:anywhere; max-width:100% }
  .card .prov, .card .side { pointer-events:none }
  .card .prov a, .card details.menu { pointer-events:auto }
  .card:has(details.menu[open]) { z-index:5 }
  header.bar { z-index:7 }
  .card .cover:focus-visible { outline:2px solid light-dark(#0b62d6,#7ab8ff);outline-offset:-3px }
  .card .menu-items { min-width:11rem; max-width:min(16rem,calc(100vw - 2.6rem)); width:max-content; overflow-y:auto; overscroll-behavior:contain }
  .card .menu-items button { overflow-wrap:anywhere }
  .menu-items .danger:disabled { opacity:.62; cursor:default; background:none }
  .menu-items .picker { padding:.35rem; width:min(14rem,calc(100vw - 2.8rem)) }
  .menu-items:has(.picker) > :not(.picker) { display:none }
  .picker input { display:block; font:inherit; width:100%; min-width:0; border-radius:5px; background:transparent;
    border:1px solid light-dark(#d8d8e0,#474754); color:inherit; padding:.4rem .55rem }
  .picker button { width:100%; border-radius:5px; padding:.44rem .55rem }
  .picker .muted { display:block; padding:.3rem }
  details.menu.above .menu-items { bottom:calc(100% + 4px); top:auto }
  @media(max-width:640px) {
    .card .side { column-gap:.5rem }
    .card .side details.menu { margin-left:auto }
    .picker input { font-size:16px }
  }
`;

export const MENU_SCRIPT = String.raw`
  function place(menu) {
    const trigger=menu.querySelector('summary').getBoundingClientRect();
    const box=menu.querySelector('.menu-items');
    const above=trigger.top-(document.querySelector('header.bar')?.getBoundingClientRect().bottom || 0);
    const below=innerHeight-trigger.bottom;
    box.style.maxHeight='';
    const flip=below<box.offsetHeight+12 && above>below;
    menu.classList.toggle('above',flip);
    box.style.maxHeight=Math.max(100,(flip?above:below)-12)+'px';
    box.style.right='0px';
    const x=box.getBoundingClientRect().left;
    if(x<8) box.style.right=(x-8)+'px';
  }
  function closeOthers(except) {
    for(const menu of document.querySelectorAll('details.menu[open]')) {
      if(menu!==except) menu.open=false;
    }
  }
  async function assign(box,project,options={}) {
    const {slug,current}=box.dataset;
    const response=await fetch('/api/publications/'+encodeURIComponent(slug)+'/project',{
      method:'PUT',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({project,expectedProject:box.dataset.project||null,expectedArtifacts:{[slug]:current},...options})
    });
    if(!response.ok) throw Error((await response.json()).error || 'Could not change the project');
    location.reload();
  }
  async function pick(box) {
    const picker=document.createElement('div'),input=document.createElement('input'),choices=document.createElement('div');
    picker.className='picker';
    input.placeholder='Project name';
    input.setAttribute('aria-label','Project name');
    input.maxLength=100;
    input.autocomplete='off';
    picker.append(input,choices);
    box.append(picker);
    input.focus({preventScroll:true});
    const projects=[];
    let cursor;
    do {
      const url=new URL('/api/publications',location.origin);
      url.searchParams.set('kind','project');
      url.searchParams.set('detail','summary');
      url.searchParams.set('limit','200');
      if(cursor) url.searchParams.set('cursor',cursor);
      const response=await fetch(url);
      if(!response.ok) throw Error('Could not load projects');
      const page=await response.json();
      projects.push(...page.publications);
      cursor=page.nextCursor;
    } while(cursor && picker.isConnected);
    if(!picker.isConnected) return;
    function option(label,slug,options) {
      const button=document.createElement('button');
      button.type='button';
      button.textContent=label;
      button.addEventListener('click',()=>assign(box,slug,options).catch(e=>alert(e.message)));
      choices.append(button);
    }
    function refresh() {
      const name=input.value.trim().replace(/\s+/gu,' ').normalize('NFC');
      const key=name.toLowerCase();
      choices.replaceChildren();
      const matches=projects.filter(p=>p.title.toLowerCase().includes(key)||p.slug.includes(key));
      const exact=matches.find(p=>p.title.toLowerCase()===key||p.slug===key);
      if(exact && exact.slug!==box.dataset.project) option(exact.title,exact.slug);
      for(const p of matches) if(p!==exact && p.slug!==box.dataset.project) option(p.title,p.slug);
      if(key && !exact) {
        const slug=key.replace(/[^a-z0-9]+/g,'-').slice(0,64).replace(/^-|-$/g,'')||'project-'+Date.now();
        option('Create “'+name+'”',slug,{createProjectName:name});
      }
      if(!choices.childElementCount) {
        const note=document.createElement('span');
        note.className='muted';
        note.textContent=exact?'Already in this project':'Type a name to create a project';
        choices.append(note);
      }
      place(box.closest('details'));
    }
    input.addEventListener('input',refresh);
    input.addEventListener('keydown',e=>{
      if(e.key==='Enter'&&!e.isComposing) {
        e.preventDefault();
        if(input.value.trim()) {
          const options=choices.querySelectorAll('button');
          const exact=Array.from(options).find(b=>b.textContent.toLowerCase()===input.value.trim().toLowerCase());
          const create=Array.from(options).find(b=>b.textContent.startsWith('Create “'));
          (exact || create || (options.length===1 && options[0]))?.click();
        }
      }
    });
    refresh();
  }
  for(const menu of document.querySelectorAll('details.menu')) {
    menu.addEventListener('toggle',()=>{
      if(menu.open){closeOthers(menu);place(menu);}
      else menu.querySelector('.picker')?.remove();
    });
    menu.addEventListener('keydown',e=>{
      if(e.key!=='Escape') return;
      const picker=menu.querySelector('.picker');
      if(picker) {picker.remove();menu.querySelector('[data-pick]').focus();place(menu);}
      else {menu.open=false;menu.querySelector('summary').focus();}
    });
  }
  for(const name of ['focusin','pointerdown']) document.addEventListener(name,e=>closeOthers(e.target.closest('details.menu')));
  window.addEventListener('resize',()=>document.querySelectorAll('details.menu[open]').forEach(place));
  document.addEventListener('click',async e=>{
    const button=e.target.closest('button');
    const box=button?.closest('.menu-items[data-slug]');
    if(!box) return;
    try {
      if(button.hasAttribute('data-pick')) await pick(box);
      if(button.hasAttribute('data-detach')) await assign(box,null);
      if(button.hasAttribute('data-pin')) await assign(box,box.dataset.project,{pinnedSlugs:button.dataset.pin==='true'?[box.dataset.slug]:[]});
      if(button.dataset.del && confirm('Delete "'+button.dataset.del+'" and all its revisions?')) {
        const {id,current}=box.dataset;
        const res=await fetch('/api/publications/'+encodeURIComponent(button.dataset.del),{
          method:'DELETE',headers:{'If-Match':'"'+id+':'+current+'"'}
        });
        if(!res.ok) throw Error((await res.json()).error || 'Delete failed');
        location.reload();
      }
    } catch(error) { alert(error.message); }
  });
`;
