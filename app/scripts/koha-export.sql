-- Read-only export for Koha 26.05. On the droplet (no Node): scripts/koha-export-droplet.sh
--   ./koha-export-droplet.sh INSTANCE ~/koha-export/sql
-- Default export is patrons and circulation only; catalogue came from MARCXML. FULL_CATALOGUE=1 for bib/items/auth.
-- Transform on a Mac: npx tsx scripts/migrate.ts --in --out (Node is not required on the droplet).
-- Output stays outside this workspace. Passwords and login tokens are not selected.

-- biblio_metadata. `schema` is a reserved word in MySQL, so it is not selected.
SELECT m.biblionumber, m.metadata, b.datecreated, b.timestamp
FROM biblio_metadata m
JOIN biblio b ON b.biblionumber = m.biblionumber;

-- items
SELECT itemnumber, biblionumber, homebranch, holdingbranch, barcode, itemcallnumber, cn_sort,
       itype, ccode, location, enumchron, copynumber, notforloan, itemlost, withdrawn, damaged,
       itemnotes, itemnotes_nonpublic, dateaccessioned, datelastseen, datelastborrowed,
       issues, renewals, price, replacementprice
FROM items;

-- authorities
SELECT authid, authtypecode, marcxml FROM auth_header;

-- borrowers, excluding secrets
SELECT borrowernumber, cardnumber, surname, firstname, othernames, categorycode, branchcode,
       email, emailpro, phone, mobile, dateenrolled, dateexpiry, debarred, debarredcomment,
       opacnote, borrowernotes, privacy, updated_on
FROM borrowers;

SELECT borrowernumber, code, attribute FROM borrower_attributes;

SELECT issue_id, itemnumber, borrowernumber, issuedate, date_due, lastreneweddate, renewals_count
FROM issues;

SELECT issue_id, itemnumber, borrowernumber, issuedate, date_due, lastreneweddate, renewals_count, returndate
FROM old_issues;

SELECT reserve_id, biblionumber, itemnumber, borrowernumber, branchcode, reservedate, priority, found, waitingdate, expirationdate
FROM reserves;

SELECT reserve_id, biblionumber, itemnumber, borrowernumber, branchcode, reservedate, priority, found,
       waitingdate, expirationdate, cancellationdate, cancellation_reason
FROM old_reserves;

SELECT datetime, type, itemnumber, borrowernumber FROM statistics;

SELECT categorycode, description FROM categories;
SELECT itemtype, description, notforloan FROM itemtypes;
SELECT category, authorised_value, lib FROM authorised_values WHERE category IN ('CCODE', 'LOC');

-- Koha stores one rule per row. The transform pivots these into loan_rules.
SELECT branchcode, categorycode, itemtype, rule_name, rule_value
FROM circulation_rules
WHERE rule_name IN ('issuelength', 'renewalsallowed', 'renewalperiod', 'maxissueqty', 'reservesallowed');

-- Koha 26.05 holiday tables. 26.06 renamed these.
SELECT branchcode, day, month, year, title FROM special_holidays;
SELECT branchcode, weekday, day, month, title FROM repeatable_holidays;

SELECT code, name, title, content FROM letter WHERE module IN ('circulation', 'reserves');
