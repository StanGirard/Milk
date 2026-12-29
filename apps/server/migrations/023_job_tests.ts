// A check belongs to one immutable job definition. Storing only its latest
// lease and safe diagnostic keeps tests separate from runs and observations.
export const jobTests = `
create table if not exists milk.job_tests (
  app_id text not null,
  revision_id text not null,
  name text not null,
  actor_id text not null,
  token uuid not null default gen_random_uuid(),
  binding text not null,
  started_at timestamptz not null default clock_timestamp(),
  duration_ms int,
  result jsonb,
  primary key(app_id,revision_id,name),
  foreign key(app_id,revision_id) references milk.revisions(app_id,id) on delete cascade,
  check((result is null and duration_ms is null) or (jsonb_typeof(result)='object' and duration_ms>=0))
);
revoke all on milk.job_tests from public;
`;
