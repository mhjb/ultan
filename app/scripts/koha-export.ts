/**
 * Same JSONL export as koha-export-droplet.sh, for local dev/tests (needs `koha-mysql` on PATH).
 * On the production droplet use the bash script only — Node is not installed there.
 *
 * Example (Mac with mysql tunnel, or CI):
 *   npx tsx scripts/koha-export.ts --instance INSTANCE --out ~/koha-export/sql
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export type KohaExportSpec = { file: string; sql: string };

/** Koha 26.05 read-only export; one JSON object per result row (MariaDB JSON_OBJECT). */
export const KOHA_EXPORTS: KohaExportSpec[] = [
  {
    file: "biblio_metadata.jsonl",
    sql: `SELECT JSON_OBJECT(
      'biblionumber', m.biblionumber,
      'metadata', m.metadata,
      'datecreated', b.datecreated,
      'timestamp', b.timestamp
    ) AS row
    FROM biblio_metadata m
    JOIN biblio b ON b.biblionumber = m.biblionumber`,
  },
  {
    file: "records.jsonl",
    sql: `SELECT JSON_OBJECT('biblionumber', biblionumber, 'title', title, 'author', author) AS row FROM biblio`,
  },
  {
    file: "items.jsonl",
    sql: `SELECT JSON_OBJECT(
      'itemnumber', itemnumber,
      'biblionumber', biblionumber,
      'homebranch', homebranch,
      'holdingbranch', holdingbranch,
      'barcode', barcode,
      'itemcallnumber', itemcallnumber,
      'cn_sort', cn_sort,
      'itype', itype,
      'ccode', ccode,
      'location', location,
      'enumchron', enumchron,
      'copynumber', copynumber,
      'notforloan', notforloan,
      'itemlost', itemlost,
      'withdrawn', withdrawn,
      'damaged', damaged,
      'itemnotes', itemnotes,
      'itemnotes_nonpublic', itemnotes_nonpublic,
      'dateaccessioned', dateaccessioned,
      'datelastseen', datelastseen,
      'datelastborrowed', datelastborrowed,
      'issues', issues,
      'renewals', renewals,
      'price', price,
      'replacementprice', replacementprice
    ) AS row FROM items`,
  },
  {
    file: "auth_header.jsonl",
    sql: `SELECT JSON_OBJECT('authid', authid, 'authtypecode', authtypecode, 'marcxml', marcxml) AS row FROM auth_header`,
  },
  {
    file: "borrowers.jsonl",
    sql: `SELECT JSON_OBJECT(
      'borrowernumber', borrowernumber,
      'cardnumber', cardnumber,
      'surname', surname,
      'firstname', firstname,
      'othernames', othernames,
      'categorycode', categorycode,
      'branchcode', branchcode,
      'email', email,
      'emailpro', emailpro,
      'phone', phone,
      'mobile', mobile,
      'dateenrolled', dateenrolled,
      'dateexpiry', dateexpiry,
      'debarred', debarred,
      'debarredcomment', debarredcomment,
      'opacnote', opacnote,
      'borrowernotes', borrowernotes,
      'privacy', privacy,
      'updated_on', updated_on
    ) AS row FROM borrowers`,
  },
  {
    file: "borrower_attributes.jsonl",
    sql: `SELECT JSON_OBJECT('borrowernumber', borrowernumber, 'code', code, 'attribute', attribute) AS row FROM borrower_attributes`,
  },
  {
    file: "issues.jsonl",
    sql: `SELECT JSON_OBJECT(
      'issue_id', issue_id,
      'itemnumber', itemnumber,
      'borrowernumber', borrowernumber,
      'issuedate', issuedate,
      'date_due', date_due,
      'lastreneweddate', lastreneweddate,
      'renewals_count', renewals_count
    ) AS row FROM issues`,
  },
  {
    file: "old_issues.jsonl",
    sql: `SELECT JSON_OBJECT(
      'issue_id', issue_id,
      'itemnumber', itemnumber,
      'borrowernumber', borrowernumber,
      'issuedate', issuedate,
      'date_due', date_due,
      'lastreneweddate', lastreneweddate,
      'renewals_count', renewals_count,
      'returndate', returndate
    ) AS row FROM old_issues`,
  },
  {
    file: "reserves.jsonl",
    sql: `SELECT JSON_OBJECT(
      'reserve_id', reserve_id,
      'biblionumber', biblionumber,
      'itemnumber', itemnumber,
      'borrowernumber', borrowernumber,
      'branchcode', branchcode,
      'reservedate', reservedate,
      'priority', priority,
      'found', found,
      'waitingdate', waitingdate,
      'expirationdate', expirationdate
    ) AS row FROM reserves`,
  },
  {
    file: "old_reserves.jsonl",
    sql: `SELECT JSON_OBJECT(
      'reserve_id', reserve_id,
      'biblionumber', biblionumber,
      'itemnumber', itemnumber,
      'borrowernumber', borrowernumber,
      'branchcode', branchcode,
      'reservedate', reservedate,
      'priority', priority,
      'found', found,
      'waitingdate', waitingdate,
      'expirationdate', expirationdate,
      'cancellationdate', cancellationdate,
      'cancellation_reason', cancellation_reason
    ) AS row FROM old_reserves`,
  },
  {
    file: "statistics.jsonl",
    sql: `SELECT JSON_OBJECT(
      'datetime', datetime,
      'type', type,
      'itemnumber', itemnumber,
      'borrowernumber', borrowernumber
    ) AS row FROM statistics`,
  },
  {
    file: "categories.jsonl",
    sql: `SELECT JSON_OBJECT('categorycode', categorycode, 'description', description) AS row FROM categories`,
  },
  {
    file: "itemtypes.jsonl",
    sql: `SELECT JSON_OBJECT('itemtype', itemtype, 'description', description, 'notforloan', notforloan) AS row FROM itemtypes`,
  },
  {
    file: "authorised_values.jsonl",
    sql: `SELECT JSON_OBJECT('category', category, 'authorised_value', authorised_value, 'lib', lib) AS row
    FROM authorised_values WHERE category IN ('CCODE', 'LOC')`,
  },
  {
    file: "circulation_rules.jsonl",
    sql: `SELECT JSON_OBJECT(
      'branchcode', branchcode,
      'categorycode', categorycode,
      'itemtype', itemtype,
      'rule_name', rule_name,
      'rule_value', rule_value
    ) AS row FROM circulation_rules
    WHERE rule_name IN ('issuelength', 'renewalsallowed', 'renewalperiod', 'maxissueqty', 'reservesallowed')`,
  },
  {
    file: "special_holidays.jsonl",
    sql: `SELECT JSON_OBJECT('branchcode', branchcode, 'day', day, 'month', month, 'year', year, 'title', title) AS row FROM special_holidays`,
  },
  {
    file: "repeatable_holidays.jsonl",
    sql: `SELECT JSON_OBJECT('branchcode', branchcode, 'weekday', weekday, 'day', day, 'month', month, 'title', title) AS row FROM repeatable_holidays`,
  },
  {
    file: "letter.jsonl",
    sql: `SELECT JSON_OBJECT('code', code, 'name', name, 'title', title, 'content', content) AS row
    FROM letter WHERE module IN ('circulation', 'reserves')`,
  },
];

export function parseJsonlRows(stdout: string): { rows: unknown[]; bad: number } {
  const rows: unknown[] = [];
  let bad = 0;
  for (const line of stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      rows.push(JSON.parse(trimmed) as unknown);
    } catch {
      bad += 1;
    }
  }
  return { rows, bad };
}

export function runKohaExport(options: {
  out: string;
  instance: string;
  mysqlCommand?: string;
  exports?: KohaExportSpec[];
}): { file: string; rows: number; bad: number }[] {
  mkdirSync(options.out, { recursive: true });
  const mysql = options.mysqlCommand ?? "koha-mysql";
  const specs = options.exports ?? KOHA_EXPORTS;
  const summary: { file: string; rows: number; bad: number }[] = [];
  for (const spec of specs) {
    const result = spawnSync(mysql, [options.instance, "-N", "-B", "-e", spec.sql], {
      encoding: "utf8",
      maxBuffer: 512 * 1024 * 1024,
    });
    if (result.status !== 0) {
      const detail = `${result.stderr ?? ""}\n${result.stdout ?? ""}`.trim().slice(0, 800);
      throw new Error(`${spec.file}: ${detail || "koha-mysql failed"}`);
    }
    const { rows, bad } = parseJsonlRows(result.stdout);
    writeFileSync(
      join(options.out, spec.file),
      rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""),
    );
    summary.push({ file: spec.file, rows: rows.length, bad });
  }
  return summary;
}

function main() {
  const instanceFlag = process.argv.indexOf("--instance");
  const outFlag = process.argv.indexOf("--out");
  const mysqlFlag = process.argv.indexOf("--mysql");
  const instance = instanceFlag >= 0 ? process.argv[instanceFlag + 1] : "";
  const out = outFlag >= 0 ? process.argv[outFlag + 1] : "";
  const mysqlCommand = mysqlFlag >= 0 ? process.argv[mysqlFlag + 1] : undefined;
  if (!instance || !out) {
    throw new Error("Usage: koha-export.ts --instance NAME --out DIR [--mysql koha-mysql]");
  }
  const summary = runKohaExport({ out, instance, mysqlCommand });
  for (const line of summary) {
    process.stdout.write(`${line.file} ${line.rows}${line.bad ? ` bad-json:${line.bad}` : ""}\n`);
  }
  process.stdout.write("ok\n");
}

if (process.argv[1]?.endsWith("koha-export.ts")) main();