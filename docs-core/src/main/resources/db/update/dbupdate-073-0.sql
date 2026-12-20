-- Native apps hold one credential per device instead of a browser cookie. This adds its table, the table
-- of the one-shot codes a browser sign-in hands to the app, and the date of the sign-in behind a session.
--
-- AUT_SIGNINDATE_D is when the user last proved who they are. AUT_CREATIONDATE_D cannot say that: a
-- renewal moves it. NULL means a session from before this column; its creation date counts instead.
alter table T_AUTHENTICATION_TOKEN add column if not exists AUT_SIGNINDATE_D timestamp;
-- One row per signed-in device. No foreign keys: the user deletion and clean_storage remove the rows.
--   DTK_ID_C              id, by which the user revokes the device
--   DTK_IDUSER_C          owner
--   DTK_NAME_C            device name, shown to the user
--   DTK_PLATFORM_C        ios, ipados, android or other
--   DTK_TOKENHASH_C       SHA-256 of the token, in hex; the token itself is stored nowhere
--   DTK_PREFIX_C          first characters of the token, for display
--   DTK_SIGNINDATE_D      when the user signed in to issue it; limits the token of an external account
--   DTK_CREATEDATE_D      creation
--   DTK_LASTUSEDDATE_D    last use, kept to the minute; NULL until the first use
--   DTK_DELETEDATE_D      revocation
--   DTK_CREDENTIALEPOCH_N credential epoch of the user at the sign-in; another epoch ends the token
-- There is no expiry column: the limits follow from these dates and the configured session lifetime.
create cached table if not exists T_DEVICE_TOKEN ( DTK_ID_C varchar(36) not null, DTK_IDUSER_C varchar(36) not null, DTK_NAME_C varchar(100) not null, DTK_PLATFORM_C varchar(20) not null, DTK_TOKENHASH_C varchar(100) not null, DTK_PREFIX_C varchar(20) not null, DTK_SIGNINDATE_D timestamp not null, DTK_CREATEDATE_D timestamp not null, DTK_LASTUSEDDATE_D timestamp, DTK_DELETEDATE_D timestamp, DTK_CREDENTIALEPOCH_N bigint not null, primary key (DTK_ID_C) );
create unique index if not exists IDX_DTK_TOKENHASH_C on T_DEVICE_TOKEN (DTK_TOKENHASH_C);
create index if not exists IDX_DTK_IDUSER_C on T_DEVICE_TOKEN (DTK_IDUSER_C);
-- One row per code that is waiting to be exchanged for a device token. The sign-in date and the epoch are
-- those of the browser session that approved it, and the token takes them over.
create cached table if not exists T_DEVICE_CODE ( DCD_ID_C varchar(36) not null, DCD_CODEHASH_C varchar(100) not null, DCD_IDUSER_C varchar(36) not null, DCD_CHALLENGE_C varchar(100) not null, DCD_REDIRECTURI_C varchar(500) not null, DCD_SIGNINDATE_D timestamp not null, DCD_CREATEDATE_D timestamp not null, DCD_CREDENTIALEPOCH_N bigint not null, primary key (DCD_ID_C) );
create unique index if not exists IDX_DCD_CODEHASH_C on T_DEVICE_CODE (DCD_CODEHASH_C);
update T_CONFIG set CFG_VALUE_C = '73' where CFG_ID_C = 'DB_VERSION';
