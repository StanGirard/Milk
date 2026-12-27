-- Run inside the migration runner's transaction and advisory lock.
create schema if not exists milk;
revoke all on schema milk from public;

-- Default Better Auth models. PostgREST must never serve public or milk.
create table if not exists public."user" (
  id text primary key,
  name text not null,
  email text not null unique,
  "emailVerified" boolean not null default false,
  image text,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create table if not exists public."session" (
  id text primary key,
  "expiresAt" timestamptz not null,
  token text not null unique,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now(),
  "ipAddress" text,
  "userAgent" text,
  "userId" text not null references public."user" on delete cascade
);
create index if not exists session_user_id on public."session" ("userId");
create table if not exists public."account" (
  id text primary key,
  "accountId" text not null,
  "providerId" text not null,
  "userId" text not null references public."user" on delete cascade,
  "accessToken" text,
  "refreshToken" text,
  "idToken" text,
  "accessTokenExpiresAt" timestamptz,
  "refreshTokenExpiresAt" timestamptz,
  scope text,
  password text,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now(),
  unique ("providerId", "accountId")
);
create index if not exists account_user_id on public."account" ("userId");
create table if not exists public."verification" (
  id text primary key,
  identifier text not null,
  value text not null,
  "expiresAt" timestamptz not null,
  "createdAt" timestamptz not null default now(),
  "updatedAt" timestamptz not null default now()
);
create index if not exists verification_identifier on public."verification" (identifier);
revoke all on public."user", public."account", public."session", public."verification" from public;

create table if not exists milk.workspace_members (
  user_id text primary key references public."user",
  is_admin boolean not null default false,
  disabled boolean not null default false,
  created_at timestamptz not null default now()
);
create table if not exists milk.invites (
  id text primary key default gen_random_uuid()::text,
  token_hash text not null unique,
  email text,
  created_by text references public."user",
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create table if not exists milk.cli_tokens (
  id text primary key default gen_random_uuid()::text,
  user_id text not null references public."user",
  name text not null,
  token_hash text not null unique,
  expires_at timestamptz not null,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists tokens_by_user on milk.cli_tokens(user_id);

create table if not exists milk.apps (
  id text primary key default gen_random_uuid()::text,
  slug text not null unique check (length(slug) <= 63 and slug ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$'),
  name text not null,
  description text not null default '',
  owner_id text not null references public."user",
  revision_id text not null,
  version integer not null default 1 check (version > 0),
  updated_at timestamptz not null default now()
);
create table if not exists milk.app_members (
  app_id text references milk.apps,
  user_id text references public."user",
  role text not null check (role in ('viewer','editor')),
  primary key (app_id, user_id)
);
create index if not exists apps_by_member on milk.app_members(user_id);
create table if not exists milk.favorites (
  app_id text references milk.apps,
  user_id text references public."user",
  primary key (app_id, user_id)
);
create table if not exists milk.revisions (
  id text primary key default gen_random_uuid()::text,
  app_id text not null references milk.apps,
  author_id text not null references public."user",
  base_version integer not null check (base_version >= 0),
  manifest jsonb not null check (jsonb_typeof(manifest) = 'object'),
  source jsonb not null check (jsonb_typeof(source) = 'object'),
  assets jsonb not null check (jsonb_typeof(assets) = 'object'),
  changes jsonb not null default '[]' check (jsonb_typeof(changes) = 'array'),
  created_at timestamptz not null default now(),
  unique (app_id, id)
);
create table if not exists milk.activations (
  app_id text not null,
  version integer not null check (version > 0),
  revision_id text not null,
  actor_id text not null references public."user",
  created_at timestamptz not null default now(),
  primary key (app_id, version),
  unique (app_id, version, revision_id),
  foreign key (app_id, revision_id) references milk.revisions(app_id, id)
);
-- An app cannot point to another app's revision or an unrecorded activation.
do $$
begin
  if not exists (select from pg_constraint where conrelid = 'milk.apps'::regclass
                 and conname = 'live_activation') then
    alter table milk.apps add constraint live_activation
      foreign key (id, version, revision_id)
      references milk.activations(app_id, version, revision_id)
      deferrable initially deferred;
  end if;
end $$;

create table if not exists milk.environments (
  app_id text not null,
  environment text not null check (environment in ('production','preview')),
  revision_id text not null,
  schema_name text not null unique check (octet_length(schema_name) between 1 and 63),
  role_name text not null unique check (octet_length(role_name) between 1 and 63),
  definition jsonb not null check (jsonb_typeof(definition) = 'object'),
  primary key (app_id, environment, revision_id),
  foreign key (app_id, revision_id) references milk.revisions(app_id, id)
);
create unique index if not exists one_production on milk.environments(app_id)
  where environment = 'production';

create table if not exists milk.connectors (
  id text primary key,
  name text not null,
  url text not null check (url like 'https://%'),
  tools jsonb not null check (jsonb_typeof(tools) = 'array'),
  created_by text not null references public."user",
  created_at timestamptz not null default now()
);
create table if not exists milk.user_connections (
  user_id text references public."user",
  connector text not null,
  ciphertext text not null,
  updated_at timestamptz not null default now(),
  primary key (user_id, connector)
);
create table if not exists milk.audit (
  id text primary key default gen_random_uuid()::text,
  actor_id text references public."user",
  app_id text references milk.apps,
  action text not null,
  details jsonb not null default '{}' check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);
create index if not exists audit_by_app on milk.audit(app_id, created_at desc);

create or replace function milk.reject_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'cannot mutate append-only table %', tg_table_name using errcode = '55000';
end $$;
do $$
declare
  relation text;
begin
  foreach relation in array array['revisions', 'activations', 'connectors', 'audit'] loop
    if not exists (select from pg_trigger where tgrelid = ('milk.' || relation)::regclass
                   and tgname = 'append_only') then
      execute format('create trigger append_only before update or delete or truncate on milk.%I
                      for each statement execute function milk.reject_mutation()', relation);
    end if;
    -- Retain statement protection for TRUNCATE and zero-match writes.
    -- Guard each affected row independently, including MERGE actions.
    if not exists (select from pg_trigger where tgrelid = ('milk.' || relation)::regclass
                   and tgname = 'append_only_row') then
      execute format('create trigger append_only_row before update or delete on milk.%I
                      for each row execute function milk.reject_mutation()', relation);
    end if;
  end loop;
end $$;
revoke all on all tables in schema milk from public;
revoke all on all functions in schema milk from public;
