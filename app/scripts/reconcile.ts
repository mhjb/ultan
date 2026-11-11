import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatReconcileReport, reconcile, type KohaExport, type LoadedLibrary } from "../src/domain/reconcile.ts";

function readJsonl<T>(directory: string, name: string): T[] {
  const raw = readFileSync(join(directory, name), "utf8");
  return raw.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => JSON.parse(line) as T);
}

function loadSource(directory: string): KohaExport {
  return {
    borrowers: readJsonl(directory, "borrowers.jsonl"),
    items: readJsonl(directory, "items.jsonl"),
    issues: readJsonl(directory, "issues.jsonl"),
    oldIssues: readJsonl(directory, "old_issues.jsonl"),
    reserves: readJsonl(directory, "reserves.jsonl"),
    oldReserves: readJsonl(directory, "old_reserves.jsonl"),
    statistics: readJsonl(directory, "statistics.jsonl"),
    records: readJsonl(directory, "records.jsonl"),
    authorities: readJsonl(directory, "auth_header.jsonl"),
  };
}

function loadLibrary(directory: string): LoadedLibrary {
  return {
    patrons: readJsonl(directory, "patrons.jsonl"),
    items: readJsonl(directory, "items.jsonl"),
    loans: readJsonl(directory, "loans.jsonl"),
    holds: readJsonl(directory, "holds.jsonl"),
    records: readJsonl(directory, "records.jsonl"),
    authorities: readJsonl(directory, "authorities.jsonl"),
    statistics: readJsonl(directory, "statistics.jsonl"),
  };
}

function main() {
  const inputFlag = process.argv.indexOf("--in");
  const outputFlag = process.argv.indexOf("--out");
  const input = process.argv[inputFlag + 1];
  const output = process.argv[outputFlag + 1];
  if (!input || !output) throw new Error("reconcile.ts needs --in and --out directories");
  const report = reconcile(loadSource(input), loadLibrary(output));
  process.stdout.write(formatReconcileReport(report));
  if (!report.ok) process.exitCode = 1;
}

if (process.argv[1]?.endsWith("reconcile.ts")) main();
