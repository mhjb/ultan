#!/usr/bin/env bash
# Koha 26.05 JSONL export. Droplet only: bash + koha-mysql (no Node).
# Default: patrons, loans, holds, statistics, lookups, holidays, notice templates only.
# Catalogue and authorities already came from MARCXML — not re-exported unless FULL_CATALOGUE=1.
# Usage: ./koha-export-droplet.sh INSTANCE ~/koha-export/sql
# Full SQL catalogue (unusual): FULL_CATALOGUE=1 ./koha-export-droplet.sh INSTANCE OUT
set -euo pipefail

INSTANCE="${1:?Koha instance name (sudo koha-list)}"
OUT="${2:?Output directory}"
MYSQL="${KOHA_MYSQL:-koha-mysql}"

mkdir -p "$OUT"
chmod 700 "$OUT"

run() {
  local file="$1"
  local sql="$2"
  echo "exporting $file ..."
  "$MYSQL" "$INSTANCE" -N -B -e "$sql" > "$OUT/$file"
  local n
  n=$(wc -l < "$OUT/$file" | tr -d ' ')
  echo "$file $n"
}

if [[ "${FULL_CATALOGUE:-}" == "1" ]]; then
  run records.jsonl "SELECT JSON_OBJECT('biblionumber', biblionumber, 'title', title, 'author', author) AS row FROM biblio"
  run items.jsonl "SELECT JSON_OBJECT('itemnumber', itemnumber, 'biblionumber', biblionumber, 'homebranch', homebranch, 'holdingbranch', holdingbranch, 'barcode', barcode, 'itemcallnumber', itemcallnumber, 'cn_sort', cn_sort, 'itype', itype, 'ccode', ccode, 'location', location, 'enumchron', enumchron, 'copynumber', copynumber, 'notforloan', notforloan, 'itemlost', itemlost, 'withdrawn', withdrawn, 'damaged', damaged, 'itemnotes', itemnotes, 'itemnotes_nonpublic', itemnotes_nonpublic, 'dateaccessioned', dateaccessioned, 'datelastseen', datelastseen, 'datelastborrowed', datelastborrowed, 'issues', issues, 'renewals', renewals, 'price', price, 'replacementprice', replacementprice) AS row FROM items"
  run auth_header.jsonl "SELECT JSON_OBJECT('authid', authid, 'authtypecode', authtypecode, 'marcxml', marcxml) AS row FROM auth_header"
  echo "exporting biblio_metadata.jsonl ... (large)"
  "$MYSQL" "$INSTANCE" -N -B -e "SELECT JSON_OBJECT('biblionumber', m.biblionumber, 'metadata', m.metadata, 'datecreated', b.datecreated, 'timestamp', b.timestamp) AS row FROM biblio_metadata m JOIN biblio b ON b.biblionumber = m.biblionumber" > "$OUT/biblio_metadata.jsonl"
  echo "biblio_metadata.jsonl $(wc -l < "$OUT/biblio_metadata.jsonl" | tr -d ' ')"
fi

run borrowers.jsonl "SELECT JSON_OBJECT('borrowernumber', borrowernumber, 'cardnumber', cardnumber, 'surname', surname, 'firstname', firstname, 'othernames', othernames, 'categorycode', categorycode, 'branchcode', branchcode, 'email', email, 'emailpro', emailpro, 'phone', phone, 'mobile', mobile, 'dateenrolled', dateenrolled, 'dateexpiry', dateexpiry, 'debarred', debarred, 'debarredcomment', debarredcomment, 'opacnote', opacnote, 'borrowernotes', borrowernotes, 'privacy', privacy, 'updated_on', updated_on) AS row FROM borrowers"
run borrower_attributes.jsonl "SELECT JSON_OBJECT('borrowernumber', borrowernumber, 'code', code, 'attribute', attribute) AS row FROM borrower_attributes"
run issues.jsonl "SELECT JSON_OBJECT('issue_id', issue_id, 'itemnumber', itemnumber, 'borrowernumber', borrowernumber, 'issuedate', issuedate, 'date_due', date_due, 'lastreneweddate', lastreneweddate, 'renewals_count', renewals_count) AS row FROM issues"
run old_issues.jsonl "SELECT JSON_OBJECT('issue_id', issue_id, 'itemnumber', itemnumber, 'borrowernumber', borrowernumber, 'issuedate', issuedate, 'date_due', date_due, 'lastreneweddate', lastreneweddate, 'renewals_count', renewals_count, 'returndate', returndate) AS row FROM old_issues"
run reserves.jsonl "SELECT JSON_OBJECT('reserve_id', reserve_id, 'biblionumber', biblionumber, 'itemnumber', itemnumber, 'borrowernumber', borrowernumber, 'branchcode', branchcode, 'reservedate', reservedate, 'priority', priority, 'found', found, 'waitingdate', waitingdate, 'expirationdate', expirationdate) AS row FROM reserves"
run old_reserves.jsonl "SELECT JSON_OBJECT('reserve_id', reserve_id, 'biblionumber', biblionumber, 'itemnumber', itemnumber, 'borrowernumber', borrowernumber, 'branchcode', branchcode, 'reservedate', reservedate, 'priority', priority, 'found', found, 'waitingdate', waitingdate, 'expirationdate', expirationdate, 'cancellationdate', cancellationdate, 'cancellation_reason', cancellation_reason) AS row FROM old_reserves"
run statistics.jsonl "SELECT JSON_OBJECT('datetime', datetime, 'type', type, 'itemnumber', itemnumber, 'borrowernumber', borrowernumber) AS row FROM statistics"
run categories.jsonl "SELECT JSON_OBJECT('categorycode', categorycode, 'description', description) AS row FROM categories"
run itemtypes.jsonl "SELECT JSON_OBJECT('itemtype', itemtype, 'description', description, 'notforloan', notforloan) AS row FROM itemtypes"
run authorised_values.jsonl "SELECT JSON_OBJECT('category', category, 'authorised_value', authorised_value, 'lib', lib) AS row FROM authorised_values WHERE category IN ('CCODE', 'LOC')"
run circulation_rules.jsonl "SELECT JSON_OBJECT('branchcode', branchcode, 'categorycode', categorycode, 'itemtype', itemtype, 'rule_name', rule_name, 'rule_value', rule_value) AS row FROM circulation_rules WHERE rule_name IN ('issuelength', 'renewalsallowed', 'renewalperiod', 'maxissueqty', 'reservesallowed')"
run special_holidays.jsonl "SELECT JSON_OBJECT('branchcode', branchcode, 'day', day, 'month', month, 'year', year, 'title', title) AS row FROM special_holidays"
run repeatable_holidays.jsonl "SELECT JSON_OBJECT('branchcode', branchcode, 'weekday', weekday, 'day', day, 'month', month, 'title', title) AS row FROM repeatable_holidays"
run letter.jsonl "SELECT JSON_OBJECT('code', code, 'name', name, 'title', title, 'content', content) AS row FROM letter WHERE module IN ('circulation', 'reserves')"

echo ok