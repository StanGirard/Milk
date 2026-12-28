// Existing team resources remain available under their original terms.
// Restricted resources are linked by app ID. Slugs can be reused after deletion.
export const resourceGrants = `
alter table milk.team_senders add column if not exists all_apps boolean not null default true;
alter table milk.team_buckets add column if not exists all_apps boolean not null default true;
create unique index if not exists sender_org_id on milk.team_senders(organization_id,id);
create unique index if not exists bucket_org_id on milk.team_buckets(organization_id,id);
create table if not exists milk.service_grants (
  organization_id text not null,
  app_id text not null,
  sender_id uuid,
  bucket_id uuid,
  check (num_nonnulls(sender_id,bucket_id)=1),
  unique (sender_id,app_id),
  unique (bucket_id,app_id),
  foreign key(organization_id,app_id) references milk.apps(organization_id,id) on delete cascade,
  foreign key(organization_id,sender_id) references milk.team_senders(organization_id,id) on delete cascade,
  foreign key(organization_id,bucket_id) references milk.team_buckets(organization_id,id) on delete cascade
);
create index if not exists service_grants_by_app on milk.service_grants(app_id);
revoke all on milk.service_grants from public;
`;
