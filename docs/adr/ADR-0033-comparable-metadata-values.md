# ADR-0033 — Compare metadata numbers and dates through a derived double column, filtered in SQL

- **Status:** accepted
- **Date:** 2026-12-19
- **Issue:** none; groundwork for the v3.9 metadata search.

## Context

Every custom metadata value is stored as text in `T_DOCUMENT_METADATA.DME_VALUE_C varchar(4000)`,
whatever the type of its definition. A date is its epoch milliseconds written as digits. Searching
documents by a number or date range needs an order that text does not have (`'10' < '9'`).

Two further facts shape the choice. The document list applies its access rules in SQL, so a filter
written in SQL is covered by them. And values written before this change were validated as readable by
Java, not by the database, so a stored text may be one that a database cast refuses.

## Decision

1. `T_DOCUMENT_METADATA` gets one nullable column, `DME_NUMBER_N double precision`, holding the value
   of an INTEGER, FLOAT or DATE definition as a number. The text stays the source of truth and the
   only thing the API returns; the number is derived from it and used only to compare.
2. `MetadataUtil.toNumber` is the only code that computes it. Every write of a value stores both, and
   emptying a value empties both. NULL means "no number": another type, no value, or a float that is
   not finite.
3. Rows that existed before the column are filled by an idempotent startup one-shot
   (`MetadataNumberBackfillUtil`, under ADR-0030) that calls the same method. Texts it cannot read
   keep NULL and are reported in one log line per start. It runs only in the normal startup
   (`AppContext.warmUp`), which opens a transaction for startup alone.
4. Metadata filters run in SQL, beside the access rules: numbers and dates on this column, the other
   types on the text. Lucene gets a single combined metadata text field, for plain-word search only.
5. The column is indexed as (definition, number), and the table by document. The text is not indexed.

## Consequences

- A double is exact for every integer up to 2^53. That covers every INTEGER value and every calendar
  date in use. A larger timestamp is kept as text but compares only approximately.
- A value that has no number is never found by a range. For a non-finite float that is intended; for
  an unreadable text the log names the rows.
- Any new code that writes `DME_VALUE_C` must write the number too. `DocumentMetadataDao.update`
  copies fields one by one, so a test fails when its copy line is missing.
- The one-shot commits the startup transaction, so it stays the last step of `AppContext.startUp`, and
  it is skipped when the normal startup failed and a request or a completion callback builds the
  context later. Committing there would make half of that request's work durable. A separate
  transaction would not be safe either: the request may hold locks on the same rows, and the one-shot
  would wait for its own caller. One log line says it was skipped, and the next normal start fills the
  rows; until then they are missing from number and date searches.
  Each start reads the rows that can never get a number again. The (definition, number) index can
  serve that read; its cost has not been measured.
- Changing this later means a new query layer and another backfill.

## Alternatives considered

- Casting the text inside the query — rejected: a database may evaluate the cast on rows of another
  field type and fail the whole search.
- Filling the column in the SQL migration — rejected: H2 and PostgreSQL do not read numbers alike, and
  one unreadable text would stop the upgrade.
- Typed Lucene fields per definition — rejected: renaming a definition would need a reindex, and the
  counts would come from a different engine than the access rules.
- One column per type (integer, decimal, timestamp) — rejected: three columns and three indexes for
  one comparison, with no value in use that a double gets wrong.
- An index on the text — rejected: a 4,000-character value can exceed PostgreSQL's B-tree entry limit
  and fail an upgrade or a later save, and it would not help a "contains" search.
