import type { Database } from "../db/database.ts";
import { displayCode, mapFromRows, type LabelMap } from "../web/labels.ts";

export type CodeLabels = {
  branches: LabelMap;
  collections: LabelMap;
  itemTypes: LabelMap;
  roles: LabelMap;
};

export async function loadCodeLabels(db: Database): Promise<CodeLabels> {
  const [branchRows, collectionRows, itemTypeRows, roleRows] = await Promise.all([
    db.all<{ code: string; name: string }>("select code, name from branches order by name"),
    db.all<{ code: string; label: string }>("select code, label from lookups where kind = 'collection' order by label"),
    db.all<{ code: string; label: string }>("select code, label from lookups where kind = 'item_type' order by label"),
    db.all<{ code: string; label: string }>("select code, label from lookups where kind = 'staff_role' order by label"),
  ]);
  return {
    branches: new Map(branchRows.map((row) => [row.code, row.name])),
    collections: mapFromRows(collectionRows),
    itemTypes: mapFromRows(itemTypeRows),
    roles: mapFromRows(roleRows),
  };
}

export async function branchOptions(db: Database): Promise<{ code: string; label: string }[]> {
  const rows = await db.all<{ code: string; name: string }>("select code, name from branches order by name");
  return rows.map((row) => ({ code: row.code, label: row.name || `${row.code} (code)` }));
}

export async function lookupOptions(db: Database, kind: string): Promise<{ code: string; label: string }[]> {
  const rows = await db.all<{ code: string; label: string }>(
    "select code, label from lookups where kind = ? order by label",
    [kind],
  );
  return rows.map((row) => ({
    code: row.code,
    label: row.label?.trim() ? row.label : `${row.code} (code)`,
  }));
}

export function labelFor(code: string, map: LabelMap): string {
  return displayCode(code, map);
}
