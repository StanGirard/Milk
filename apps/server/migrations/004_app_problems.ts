// Failures seen while an app runs, grouped per revision. Publishing a new
// revision starts from an empty list, so nothing needs to be dismissed.
export const appProblems = `
create table if not exists milk.app_problems (
  app_id text not null,
  revision_id text not null,
  message text not null check (length(message) between 1 and 300),
  file text not null default '' check (length(file) <= 100),
  line integer not null default 0,
  count bigint not null default 1,
  last_seen_at timestamptz not null default now(),
  primary key (revision_id, message, file, line),
  foreign key (app_id, revision_id) references milk.revisions(app_id, id) on delete cascade
);
revoke all on milk.app_problems from public;
`;
