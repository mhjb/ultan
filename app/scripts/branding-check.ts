import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const skip = new Set(["node_modules", ".git", "local", "dist", ".wrangler", "public"]);
const forbidden = new RegExp(
  [
    ["ram", "sey"].join(""),
    ["chap", "laincy"].join(""),
    ["pipi", "tea"].join(""),
    ["matthew.", "bartlett"].join(""),
    ["chap", "laincy", "v", "uw"].join(""),
    `\\b${["V", "U", "W"].join("")}\\b`,
  ].join("|"),
  "i",
);
const hits: string[] = [];

function walk(directory: string) {
  for (const entry of readdirSync(directory)) {
    if (skip.has(entry)) continue;
    const path = join(directory, entry);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      walk(path);
      continue;
    }
    if (stat.size > 1_000_000) continue;
    if (/\.(woff2|png|jpg|jpeg|gif|webp|ico)$/i.test(entry)) continue;
    const text = readFileSync(path, "utf8");
    if (forbidden.test(text)) hits.push(relative(root, path));
  }
}

walk(root);
if (hits.length > 0) {
  console.error("Instance strings found in tracked-looking files:");
  for (const hit of hits) console.error(`  ${hit}`);
  process.exit(1);
}
console.log("Branding check passed.");
