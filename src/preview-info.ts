import { escapeHtml as esc } from "./render.ts";
import type { Artifact } from "./types.ts";

// Drawn on a 16px grid. The two tones share one foreground in each theme.
const fill = (d: string, opacity = 1) => `<path d="${d}" opacity="${opacity}" fill-rule="evenodd"/>`;
const line = (d: string, width: number) =>
  `<path d="${d}" stroke="currentColor" fill="none" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
const icons = {
  file: fill("M1 5h14v7q0 2-2 2H3q-2 0-2-2z", 0.22) +
    fill("M1 6V4q0-2 2-2h10q2 0 2 2v2zM3 3.4v1.2h1.3V3.4zm2.4 0v1.2h1.3V3.4zM3.3 8h3.1v4H3.3zm4.6 0h4.8v1.3H7.9zm0 2.7h3.5V12H7.9z"),
  folder: fill("M1 11V4q0-1.8 1.8-1.8h3.4L8 4h4q2 0 2 2v5z", 0.48) +
    fill("M1 12.5 2.3 7.7q.4-1.4 1.8-1.4h10q1.4 0 1 1.4l-1.3 4.8Q13.4 14 12 14H2.1Q.6 14 1 12.5Z"),
  repo: fill("M2 4q0-2.5 2.5-2.5H14v10H4.5q-1 0-1 .9t1 .9H14v1.4H4.5Q2 14.7 2 12.3zM6 1.5V8l2-1.5L10 8V1.5Z") +
    fill("M6 1.5V8l2-1.5L10 8V1.5ZM4.5 11.5h8v1.8h-8a.9.9 0 1 1 0-1.8", 0.29),
  agent: fill("M1 5 8 1l7 4-7 4z") +
    fill("M1 8.3 3.2 7 8 9.7 12.8 7 15 8.3l-7 4z", 0.64) +
    fill("M1 11.5l2.2-1.3L8 13l4.8-2.8 2.2 1.3-7 4z", 0.34),
  session: fill("M3 2h10q2 0 2 2v7q0 2-2 2H7l-4 2.4V13q-2 0-2-2V4q0-2 2-2Z", 0.21) +
    line("m4.4 5.4 2.4 2.1-2.4 2.1M9 9.6h2.7", 1.65),
  raw: line("M5 4.5 1.5 8 5 11.5m6-7 3.5 3.5-3.5 3.5", 1.85) +
    fill("M8.8 2h1.5L7.2 14H5.7Z", 0.5),
  branch: line("M4 2v10m0-1c0-4.5 8-1 8-7", 1.55) +
    `<circle cx="12" cy="3.8" r="2.4"/><circle cx="4" cy="12.2" r="2.4"/>`,
  arrow: fill("M5 1h10v10h-2V4.4l-9 9L2.6 12l9-9H5Z"),
  copy: fill("M1 3q0-2 2-2h6q2 0 2 2v1H6q-2 0-2 2v5H3q-2 0-2-2Z", 0.45) +
    fill("M5 7q0-2 2-2h6q2 0 2 2v6q0 2-2 2H7q-2 0-2-2Zm2 .4v5.2q0 .4.4.4h5.2q.4 0 .4-.4V7.4q0-.4-.4-.4H7.4Q7 7 7 7.4Z"),
  frame: line("M2 6V2h4m4 0h4v4m0 4v4h-4m-4 0H2v-4", 1.6) + fill("M5 5h6v6H5z", 0.35),
};

function icon(name: keyof typeof icons, label?: string) {
  const attrs = label ? `role="img" aria-label="${label}"` : 'aria-hidden="true"';
  return `<svg viewBox="0 0 16 16" ${attrs}>${icons[name]}</svg>`;
}

export const PREVIEW_INFO_CSS = `
  .preview-info {
    --muted: light-dark(#565f70, #c2c7d2);
    --accent: light-dark(#0b62d6, #7ab8ff);
    --gap: 9px;
    width: min(21.5625rem, 100vw - 1.4rem);
    max-height: calc(100dvh - 3.5rem);
    overflow-y: auto;
    border-radius: 11px;
    font-size: .8125rem;
    line-height: 1.45;
  }
  .preview-info > div { flex: none; padding: 8px 14px; }
  .preview-info > div + div { border-top: 1px solid light-dark(#e4e6eb, #32353d); }
  .preview-info .row, .preview-info a, .preview-info .branch, .preview-info button {
    display: flex; align-items: center; gap: var(--gap); min-width: 0;
  }
  .preview-info .row { min-height: 26px; }
  .preview-info svg { width: 16px; height: 16px; flex: none; fill: currentColor; }
  .preview-info .row > svg { color: light-dark(#94979e, #727c89); }
  .preview-info p { margin: 0 0 3px calc(16px + var(--gap)); overflow-wrap: anywhere; }
  .preview-info p, .preview-info .model, .preview-info a { font-size: .78125rem; color: var(--muted); }
  .preview-info a { padding: 0; gap: 4px; min-height: 26px; border-radius: 4px; }
  .preview-info .actions a { flex: none; }
  .preview-info a:hover { background: none; color: var(--accent); text-decoration: underline; }
  .preview-info #frame-link, .preview-info .branch, .preview-info .model { margin-left: auto; }
  .preview-info .repo { flex: 1; justify-content: space-between; color: var(--accent); font-size: inherit; }
  .preview-info .repo svg { width: 13px; }
  .preview-info .branch { color: light-dark(#16774b, #72dba7); gap: 3px; flex: none; max-width: 45%; }
  .preview-info .branch svg { width: 14px; }
  .preview-info code { padding: 0; background: none; font-size: .75rem; }
  .preview-info code, .preview-info span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .preview-info b { white-space: nowrap; font-weight: 600; }
  .preview-info #session-id { user-select: all; letter-spacing: -.35px; }
  .preview-info #copy-session {
    margin: 0 -7px 0 auto; padding: 0; flex: none; justify-content: center;
    width: 30px; height: 28px; border-radius: 5px; color: var(--muted);
  }
  .preview-info #copy-session:hover { color: var(--accent); background: light-dark(#eaf1ff, #1c3355); }
  @media (max-width: 370px) {
    .preview-info { --gap: 6px; }
    .preview-info > div { padding-inline: 10px; }
    .preview-info .actions svg[aria-hidden] { display: none; }
  }
  @media (pointer: coarse) {
    .preview-info a, .preview-info #copy-session { min-height: 32px; }
  }
`;

interface PreviewDetails {
  artifact: Artifact;
  frameSrc: string;
  age: string;
  description?: string;
  directory?: string;
  remote?: string;
  agent?: string;
  session?: { id: string; command: string };
}

export function previewInfo({ artifact, frameSrc, age, description, directory, remote, agent, session }: PreviewDetails) {
  const { kind, id, context } = artifact;
  const format = kind === "static-folder" ? "Folder" : ["csv", "html", "json", "mdx", "svg"].includes(kind) ? kind.toUpperCase() : kind;
  const branch = context.git?.branch;
  const model = context.publisher?.model;
  const rows: string[] = [];
  if (directory || branch) {
    rows.push(`<div class="row">${icon("folder", "Directory")}
      ${directory ? `<code title="${esc(directory)}">${esc(directory)}</code>` : ""}
      ${branch ? `<span class="branch" title="${esc(branch)}">${icon("branch", "Branch")}<code>${esc(branch)}</code></span>` : ""}
    </div>`);
  }
  if (remote) {
    rows.push(`<div class="row">${icon("repo", "Repository")}
      <a class="repo" href="https://${esc(remote)}" target="_blank" rel="noopener" title="${esc(remote)}">
        <span>${esc(remote.replace(/^github\.com\//, ""))}</span>${icon("arrow")}
      </a>
    </div>`);
  }
  if (agent) {
    rows.push(`<div class="row">${icon("agent", "Publisher")}<b>${esc(agent)}</b>
      ${model ? `<span class="model" title="${esc(model)}">${esc(model)}</span>` : ""}
    </div>`);
  }
  if (session) {
    rows.push(`<div class="row">${icon("session", "Session")}
      <code id="session-id" title="${esc(session.id)}">${esc(session.id)}</code>
      <button id="copy-session" data-command="${esc(session.command)}"
        title="Copy resume command" aria-label="Copy resume command">${icon("copy")}</button>
    </div>`);
  }
  return `<div class="menu-items preview-info">
    <div>
      <div class="row actions">${icon("file", "Format")}
        <span>${esc(format)} · ${esc(age)}</span>
        <a id="frame-link" href="${esc(frameSrc)}" title="Open preview without toolbar">${icon("frame")}Frame</a>
        <a href="/raw/${esc(id)}" title="Open raw source">${icon("raw")}Raw</a>
      </div>
      ${description ? `<p>${esc(description)}</p>` : ""}
    </div>
    ${rows.length ? `<div>${rows.join("")}</div>` : ""}
  </div>`;
}
