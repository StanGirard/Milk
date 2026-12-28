// The contract ID stays stable across label-only releases. Full revocation
// destroys it. Both endpoints must belong to the same organization.
export const appExchanges = `
create table if not exists milk.app_exchanges (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null,
  source_id text not null,
  target_id text not null,
  operation text not null,
  recipe jsonb not null,
  inputs jsonb not null,
  interactive boolean not null,
  scheduled boolean not null,
  revision uuid not null default gen_random_uuid(),
  check (source_id <> target_id and (interactive or scheduled)),
  check (recipe->>'type' in ('metric','insert') and (not scheduled or recipe->>'type'='metric')),
  unique (source_id,target_id,operation),
  foreign key (organization_id,source_id) references milk.apps(organization_id,id) on delete cascade,
  foreign key (organization_id,target_id) references milk.apps(organization_id,id) on delete cascade
);
create index if not exists exchanges_by_target on milk.app_exchanges(target_id);

-- Keep this ID even after revocation. A replacement source under the
-- same alias requires a fresh decision to enable the schedule.
alter table milk.jobs add column if not exists exchange_id uuid;
create index if not exists jobs_by_exchange on milk.jobs(exchange_id) where exchange_id is not null;

-- Receipts and business rows commit together. Only hashes of the user
-- supplied key and parameters are retained while this link exists.
create table if not exists milk.exchange_receipts (
  contract uuid not null references milk.app_exchanges(id) on delete cascade,
  request_key text not null,
  fingerprint text not null,
  receipt uuid not null default gen_random_uuid(),
  primary key (contract,request_key)
);

-- Trace both ends without retaining the request body or result. History
-- survives a revoked grant but disappears with either application.
create table if not exists milk.exchange_events (
  organization_id text not null,
  source_id text not null,
  target_id text not null,
  operation text not null,
  source_version integer not null,
  target_version integer not null,
  mode text not null check (mode in ('interactive','scheduled')),
  actor_id text not null,
  status text not null check (status in ('ok','failed','replayed')),
  created_at timestamptz not null default clock_timestamp(),
  foreign key (organization_id,source_id) references milk.apps(organization_id,id) on delete cascade,
  foreign key (organization_id,target_id) references milk.apps(organization_id,id) on delete cascade
);
create index if not exists exchange_events_source on milk.exchange_events(source_id,created_at desc);
create index if not exists exchange_events_target on milk.exchange_events(target_id,created_at desc);
create index if not exists exchange_events_usage on milk.exchange_events(source_id,target_id,operation,created_at desc);
revoke all on milk.app_exchanges, milk.exchange_receipts, milk.exchange_events from public;
`;
