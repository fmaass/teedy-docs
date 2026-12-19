-- Comparable numbers for custom metadata values.
--
-- DME_VALUE_C holds every value as text, so a number or date range cannot be asked of it: comparing
-- the text is wrong ('10' < '9'), and casting it in the query may be evaluated on rows of another
-- field type and fail the whole search.
--
--   DME_NUMBER_N  the value of an INTEGER, FLOAT or DATE definition as a number (a date is its epoch
--                 milliseconds). NULL means "no number": another type, no value, a float that is not
--                 finite, or a stored text that cannot be read as its type.
--
-- The column is written beside the value by MetadataUtil, which is the only place that computes it.
-- Existing rows are NOT filled here, because H2 and PostgreSQL do not parse numbers alike and one
-- unreadable text would fail the upgrade: MetadataNumberBackfillUtil fills them at startup with the
-- same Java code the writes use.
--
-- Two indexes: (definition, number) answers an exact value or a range within one definition, and the
-- document index answers "the values of this document", which every document view asks. DME_VALUE_C is
-- in neither on purpose: a 4,000-character value can exceed PostgreSQL's B-tree entry limit.
--
-- `double precision` is spelled the same on both databases; the dialect transform does not translate
-- a bare `double`. Every DDL line is retry-safe, because H2 commits each one on its own.
alter table T_DOCUMENT_METADATA add column if not exists DME_NUMBER_N double precision;
create index if not exists IDX_DME_IDMETADATA_NUMBER on T_DOCUMENT_METADATA (DME_IDMETADATA_C, DME_NUMBER_N);
create index if not exists IDX_DME_IDDOCUMENT on T_DOCUMENT_METADATA (DME_IDDOCUMENT_C);
update T_CONFIG set CFG_VALUE_C = '71' where CFG_ID_C = 'DB_VERSION';
