// A grant is for a durable app ID and an action. Reusing an address
// or moving a credential to a different organization never copies grants.
export const integrations = `
create unique index if not exists app_organization_ref on milk.apps(organization_id,id);

create table if not exists milk.variables (
  app_id text not null references milk.apps(id) on delete cascade,
  name text not null,
  value text not null,
  preview_value text,
  revision uuid not null default gen_random_uuid(),
  primary key(app_id,name)
);
create table if not exists milk.integrations (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references milk.organizations(id) on delete cascade,
  app_id text,
  label text not null,
  definition jsonb not null check (jsonb_typeof(definition)='object'),
  ciphertext text not null,
  enabled boolean not null default true,
  revision uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now(),
  unique(organization_id,id),
  foreign key(organization_id,app_id) references milk.apps(organization_id,id) on delete cascade
);
create index if not exists integrations_by_app on milk.integrations(organization_id,app_id);
create table if not exists milk.api_grants (
  organization_id text not null,
  app_id text not null,
  integration_id uuid not null,
  name text not null,
  primary key(app_id,name),
  foreign key(organization_id,app_id) references milk.apps(organization_id,id) on delete cascade,
  foreign key(organization_id,integration_id) references milk.integrations(organization_id,id) on delete cascade
);
create index if not exists api_grants_by_integration on milk.api_grants(integration_id);
create table if not exists milk.api_events (
  id uuid primary key default gen_random_uuid(),
  integration_id uuid not null references milk.integrations(id) on delete cascade,
  app_id text not null references milk.apps(id) on delete cascade,
  actor_id text not null,
  created_at timestamptz not null default now(),
  success boolean
);
create index if not exists api_recent on milk.api_events(integration_id,created_at desc);
create index if not exists api_events_by_app on milk.api_events(app_id);
revoke all on milk.variables, milk.integrations, milk.api_grants, milk.api_events from public;
`;
