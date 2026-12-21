// Prints the changelog section for a version, for the GitHub release.
//
//   node scripts/release-notes.mjs [version]   (default: package.json's)
//
// Finds the heading "## 1.4.0" or "## v1.4.0 (anything after)" in CHANGELOG.md or
// docs/CHANGELOG.md and prints everything up to the next "## " heading.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function sectionFor(changelog, version) {
  const lines = changelog.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^## v?${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(l));
  if (start < 0) return null;
  let end = lines.findIndex((l, i) => i > start && /^## /.test(l));
  if (end < 0) end = lines.length;
  return lines.slice(start + 1, end).join("\n").trim();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const version = process.argv[2] || JSON.parse(readFileSync("package.json", "utf8")).version;
  const file = ["CHANGELOG.md", "docs/CHANGELOG.md"].find((f) => existsSync(f));
  const notes = file && sectionFor(readFileSync(file, "utf8"), version);
  if (!notes) {
    console.error(`No "## ${version}" section in ${file || "CHANGELOG.md"}.`);
    process.exit(1);
  }
  console.log(notes);
}
