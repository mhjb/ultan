import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const spec = fileURLToPath(new URL("../../local/SPEC.md", import.meta.url));
if (!existsSync(spec)) {
  console.log("Coverage check skipped: local/SPEC.md is not present.");
  process.exit(0);
}

const prefixes = "OPAC|CAT|BR|KOHA|REF|NOTE|LBL|REP|ADM|AUTH|TOPIC|COPY|IMG|CIRC|PAT|ACCT|PWA|SCAN|KIOSK|EXP|BRAND";
const idPattern = new RegExp(`\\b(?:${prefixes})-\\d+\\b`, "g");
const ids = [...new Set(readFileSync(spec, "utf8").match(idPattern) ?? [])].sort();
const testsDir = fileURLToPath(new URL("../tests", import.meta.url));
let tests = "";

function walk(directory: string) {
  if (!existsSync(directory)) return;
  for (const entry of readdirSync(directory)) {
    const path = join(directory, entry);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(ts|tsx)$/.test(entry)) tests += readFileSync(path, "utf8");
  }
}
walk(testsDir);

const missing = ids.filter((id) => !tests.includes(id));
console.log(`${ids.length - missing.length}/${ids.length} requirement IDs are named in tests.`);
if (missing.length > 0) {
  console.log(`Not named yet: ${missing.join(", ")}`);
}
