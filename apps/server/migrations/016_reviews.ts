export const reviews = `
-- The first known contract, even for an unapproved proposal, follows each
-- immutable revision. A grant is always live and is never restored on rollback.
create table if not exists milk.action_contracts (
  app_id text not null,
  revision_id text not null,
  name text not null,
  fingerprint text not null,
  primary key(revision_id,name),
  foreign key(app_id,revision_id) references milk.revisions(app_id,id) on delete cascade
);
alter table milk.api_grants add column if not exists revision uuid not null default gen_random_uuid();
alter table milk.api_events add column if not exists outcome text
  check (outcome in ('confirmed','refused','unknown'));

create table if not exists milk.preview_activity (
  app_id text not null,
  revision_id text primary key,
  opened_at timestamptz,
  ready_at timestamptz,
  used_at timestamptz,
  foreign key(app_id,revision_id) references milk.revisions(app_id,id) on delete cascade
);
alter table milk.environments add column if not exists retired_at timestamptz;
create index if not exists retired_previews on milk.environments(retired_at,app_id)
  where environment='preview' and retired_at is not null;
create table if not exists milk.dismissals (
  app_id text not null,
  revision_id text primary key,
  discarded_at timestamptz not null default now(),
  foreign key(app_id,revision_id) references milk.revisions(app_id,id) on delete cascade
);
create or replace view milk.open_previews as
  select r.id,r.app_id from milk.revisions r join milk.apps a on a.id=r.app_id and a.version=r.base_version
  where not exists(select from milk.activations h where h.app_id=r.app_id and h.revision_id=r.id)
    and not exists(select from milk.dismissals d where d.revision_id=r.id);
revoke all on milk.action_contracts,milk.preview_activity,milk.dismissals,milk.open_previews from public;
`;
