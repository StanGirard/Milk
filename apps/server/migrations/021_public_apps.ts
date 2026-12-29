// No row means private. A new share ID invalidates all existing visitor
// frames even when the owner republishes the very same revision.
export const publicApps = `
create table if not exists milk.public_apps (
  app_id text primary key references milk.apps(id) on delete cascade,
  share_id uuid unique not null default gen_random_uuid(),
  fields jsonb not null check (jsonb_typeof(fields)='object'),
  updated_at timestamptz not null default now()
);
`;
