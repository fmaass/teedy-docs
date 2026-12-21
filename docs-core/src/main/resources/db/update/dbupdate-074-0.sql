-- A share link can stop working after a last day. SHA_EXPIRYDATE_D is that day, a calendar date of the
-- server's time zone: the link works through the end of it. NULL, the state of every existing link, means
-- the link never expires, so nothing is backfilled.
alter table T_SHARE add column if not exists SHA_EXPIRYDATE_D date;
update T_CONFIG set CFG_VALUE_C = '74' where CFG_ID_C = 'DB_VERSION';
