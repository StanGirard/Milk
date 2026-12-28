export const services = `
create table if not exists milk.app_services (
  app_id text not null references milk.apps(id) on delete cascade,
  service text not null check (service in ('email','storage')),
  enabled boolean not null default false,
  settings jsonb not null check (jsonb_typeof(settings)='object'),
  ciphertext text,
  updated_at timestamptz not null default now(),
  primary key (app_id, service)
);
create table if not exists milk.mail_events (
  id uuid primary key default gen_random_uuid(),
  app_id text not null references milk.apps(id) on delete cascade,
  actor_id text not null,
  request_key text not null,
  fingerprint text not null,
  attempts integer not null default 1 check (attempts > 0),
  state text not null check (state in ('pending','sent','failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (app_id, actor_id, request_key)
);
create index if not exists mail_recent on milk.mail_events(app_id,created_at desc);
create table if not exists milk.files (
  id uuid primary key default gen_random_uuid(),
  app_id text not null references milk.apps(id) on delete cascade,
  preview_id text,
  actor_id text not null,
  visibility text not null check (visibility in ('personal','team')),
  name text not null,
  type text not null,
  size integer not null check (size>0 and size<=5242880),
  provider text not null check (provider in ('s3','milk')),
  content bytea,
  checksum text not null,
  ready boolean not null,
  created_at timestamptz not null default now(),
  foreign key (app_id,preview_id) references milk.revisions(app_id,id) on delete cascade,
  check ((provider='milk' and content is not null and length(content)=size) or
         (provider='s3' and content is null and preview_id is null))
);
create index if not exists files_app on milk.files(app_id, preview_id, created_at desc, id desc);
revoke all on milk.app_services, milk.mail_events, milk.files from public;
`;
