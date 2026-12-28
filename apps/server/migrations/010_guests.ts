export const guests = `
create table if not exists milk.app_guests (
  user_id text primary key default 'guest_' || gen_random_uuid()::text,
  app_id text not null references milk.apps(id) on delete cascade,
  email text not null,
  name text not null,
  link_digest text,
  link_expires_at timestamptz,
  requested_at timestamptz,
  last_login timestamptz,
  unique (app_id, email)
);
create table if not exists milk.guest_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id text not null references milk.app_guests(user_id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists guest_recent on milk.guest_sessions(user_id,created_at desc);
revoke all on milk.app_guests,milk.guest_sessions from public;
`;
