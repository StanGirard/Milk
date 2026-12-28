export const jobs = `
create table if not exists milk.jobs (
  app_id text not null references milk.apps(id) on delete cascade,
  name text not null,
  definition jsonb not null check (jsonb_typeof(definition)='object'),
  enabled boolean not null default false,
  next_run timestamptz,
  primary key(app_id,name),
  check (enabled = (next_run is not null))
);
create index if not exists jobs_due on milk.jobs(next_run) where enabled;
create table if not exists milk.job_runs (
  id uuid primary key default gen_random_uuid(),
  app_id text not null references milk.apps(id) on delete cascade,
  name text not null,
  version int not null check(version>0),
  trigger text not null check(trigger in ('manual','schedule')),
  scheduled_at timestamptz not null,
  started_at timestamptz not null,
  duration_ms int not null,
  affected int not null,
  error text
);
create index if not exists job_history on milk.job_runs(app_id,started_at desc);
create unique index if not exists job_once on milk.job_runs(app_id,name,scheduled_at) where trigger='schedule';
revoke all on milk.jobs, milk.job_runs from public;
`;
