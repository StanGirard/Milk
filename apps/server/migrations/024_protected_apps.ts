// An older server must see a password-protected site as private, even
// during a rolling release. Never put its grant in the public-only table.
export const protectedApps = `
create table if not exists milk.protected_apps (
  app_id text primary key references milk.apps(id) on delete cascade,
  share_id uuid unique not null default gen_random_uuid(),
  fields jsonb not null check (jsonb_typeof(fields)='object'),
  password_hash text not null,
  attempts integer not null default 0,
  reset_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table if not exists milk.visitor_sessions (
  id uuid primary key default gen_random_uuid(),
  share_id uuid not null references milk.protected_apps(share_id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null
);
create index if not exists visitor_session_share on milk.visitor_sessions(share_id);
create index if not exists visitor_session_expiry on milk.visitor_sessions(expires_at);

create or replace view milk.visitor_grants as
  select app_id,share_id,fields,true as protected from milk.protected_apps
  union all
  select app_id,share_id,fields,false as protected from milk.public_apps p
    where not exists(select from milk.protected_apps l where l.app_id=p.app_id);
revoke all on milk.protected_apps, milk.visitor_sessions, milk.visitor_grants from public;
`;
