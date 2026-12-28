export const changes = `
create table if not exists milk.table_changes (
  topic text primary key,
  schema_name text not null references milk.environments(schema_name) on delete cascade,
  cursor uuid not null default gen_random_uuid()
);
create index if not exists changes_by_schema on milk.table_changes(schema_name);
revoke all on milk.table_changes from public;
`;
