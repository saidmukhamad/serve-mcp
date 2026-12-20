import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const changelog = readFileSync("CHANGELOG.md", "utf8");
const sections = changelog.split(/^##[ \t]+(?=\[)/m).slice(1);
const matches = sections.filter(section => section.split(/\s/, 1)[0] === `[${version}]`);
if (matches.length !== 1) {
  throw new Error(`Expected exactly one ## [${version}] entry in CHANGELOG.md`);
}

const notes = matches[0].split("\n").slice(1).join("\n").trim();
if (!notes.split("\n").some(line => line.trim() && !/^\s*#{1,6}(\s|$)/.test(line))) {
  throw new Error(`Add release notes under ## [${version}] in CHANGELOG.md`);
}
console.log(notes);
