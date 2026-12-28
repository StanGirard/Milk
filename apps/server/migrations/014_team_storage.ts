export const teamStorage = `
create table if not exists milk.team_buckets (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references milk.organizations(id) on delete cascade,
  settings jsonb not null check (jsonb_typeof(settings)='object' and settings ? 'bucket'),
  ciphertext text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists bucket_identity on milk.team_buckets
  (organization_id,(settings->>'endpoint'),(settings->>'bucket'));
create index if not exists linked_buckets on milk.app_services ((settings->>'bucketId')) where service='storage';
revoke all on milk.team_buckets from public;
`;
