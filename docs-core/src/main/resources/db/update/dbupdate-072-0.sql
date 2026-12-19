-- Document types: an administrator defines what kinds of document exist ("Invoice", "Contract") and
-- which custom metadata belong to each kind. A document carries at most one type, or none.
--
-- This is NOT the Dublin Core type in T_DOCUMENT.DOC_TYPE_C, which is free text and stays as it is.
--
-- T_DOCUMENT_TYPE, one row per type:
--   DTY_ID_C     type id (UUID)
--   DTY_NAME_C   name, as long as the name of a metadata definition
--   DTY_ICON_C   icon in the format of T_TAG.TAG_ICON_C ('emoji:<grapheme>' or 'set:<iconId>'), or NULL
--   DTY_ORDER_N  position in the list of types
-- There is no deletion date: a type is deleted for good, and only while no document uses it. There is
-- no link to the user who created it either, because a type belongs to the instance.
create cached table if not exists T_DOCUMENT_TYPE ( DTY_ID_C varchar(36) not null, DTY_NAME_C varchar(50) not null, DTY_ICON_C varchar(64), DTY_ORDER_N int not null, primary key (DTY_ID_C) );
-- T_DOCUMENT_TYPE_METADATA, the ordered metadata definitions of a type:
--   DTM_REQUIRED_B  the interface asks for a value; the API does not enforce it
--   DTM_ORDER_N     position within the type
-- Deleting a definition only marks it deleted, so no foreign key fires then: MetadataDao.delete
-- removes the links itself.
create cached table if not exists T_DOCUMENT_TYPE_METADATA ( DTM_ID_C varchar(36) not null, DTM_IDTYPE_C varchar(36) not null, DTM_IDMETADATA_C varchar(36) not null, DTM_REQUIRED_B bit not null default 0, DTM_ORDER_N int not null, primary key (DTM_ID_C), constraint FK_DTM_IDTYPE_C foreign key (DTM_IDTYPE_C) references T_DOCUMENT_TYPE (DTY_ID_C) on delete restrict on update restrict, constraint FK_DTM_IDMETADATA_C foreign key (DTM_IDMETADATA_C) references T_METADATA (MET_ID_C) on delete restrict on update restrict );
create unique index if not exists IDX_DTM_TYPE_METADATA on T_DOCUMENT_TYPE_METADATA (DTM_IDTYPE_C, DTM_IDMETADATA_C);
-- The document's type. NULL, the state of every existing document, means it has none. The foreign key
-- is declared with the column because PostgreSQL has no ADD CONSTRAINT IF NOT EXISTS: a second run
-- skips both together.
alter table T_DOCUMENT add column if not exists DOC_IDTYPE_C varchar(36) constraint FK_DOC_IDTYPE_C references T_DOCUMENT_TYPE (DTY_ID_C) on delete restrict on update restrict;
create index if not exists IDX_DOC_IDTYPE_C on T_DOCUMENT (DOC_IDTYPE_C);
update T_CONFIG set CFG_VALUE_C = '72' where CFG_ID_C = 'DB_VERSION';
