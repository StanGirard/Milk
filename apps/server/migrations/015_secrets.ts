// Private credentials follow the app ID, never a reusable slug. Unlinking
// before deletion is mandatory except for cascading organization/app removal.
export const secrets = `
create table if not exists milk.secrets (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references milk.organizations(id) on delete cascade,
  app_id text,
  name text not null check (name ~ '^[A-Z][A-Z0-9_]{0,62}$'),
  kind text not null check (kind in ('text','s3')),
  destination text,
  ciphertext text not null,
  revision uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now(),
  foreign key(organization_id,app_id) references milk.apps(organization_id,id) on delete cascade
);
create unique index if not exists app_secret_name on milk.secrets(app_id,name) where app_id is not null;
create unique index if not exists team_secret_name on milk.secrets(organization_id,name) where app_id is null;
revoke all on milk.secrets from public;

alter table milk.integrations add column if not exists account_id text;
` + ["integrations", "app_services", "team_senders", "team_buckets"].map(table => `
alter table milk.${table} add column if not exists secret_id uuid references milk.secrets(id) deferrable initially deferred;
create index if not exists ${table}_by_secret on milk.${table}(secret_id) where secret_id is not null;
`).join("");
