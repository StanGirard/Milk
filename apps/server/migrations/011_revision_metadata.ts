// Nullable for pre-existing immutable revisions. New builds record these
// checks once so navigation and data reads never unpack a complete archive.
export const revisionMetadata = `
alter table milk.revisions add column if not exists has_cover boolean;
alter table milk.revisions add column if not exists db_schema jsonb check (jsonb_typeof(db_schema)='object');
create index if not exists activations_by_revision on milk.activations (app_id,revision_id);
`;
