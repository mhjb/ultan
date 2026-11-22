import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const skip = new Set(["node_modules", ".git", "local", "dist", ".wrangler", "public", "wrangler.jsonc", ".dev.vars", `${["ram", "sey"].join("")}-koha-export`]);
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

const houseTokens = join(root, "..", "house-style", "tokens.json");
if (existsSync(houseTokens)) {
  const tokensText = readFileSync(houseTokens, "utf8");
  const allowed = new Set(
    [...tokensText.matchAll(/"(?:\$value|tint)":\s*"(#[0-9A-Fa-f]{3,8})"/g)].map((match) => match[1]!.toUpperCase()),
  );
  for (const name of ["house-tokens.css", "site.css", "house-components.css"]) {
    const path = join(root, "app", "public", name);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, "utf8");
    for (const match of text.matchAll(/#([0-9a-fA-F]{3,8})\b/g)) {
      const raw = match[0]!;
      const normalized = raw.length === 4
        ? `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toUpperCase()
        : raw.toUpperCase();
      if (!allowed.has(normalized)) hits.push(`${relative(root, path)}:${raw}`);
    }
  }
  if (hits.length > 0) {
    console.error("HOUSE-3: CSS hex values missing from tokens.json:");
    for (const hit of hits) console.error(`  ${hit}`);
    process.exit(1);
  }
}
console.log("Branding check passed.");
