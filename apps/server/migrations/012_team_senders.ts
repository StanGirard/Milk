export const teamSenders = `
create table if not exists milk.team_senders (
  id uuid primary key default gen_random_uuid(),
  organization_id text not null references milk.organizations(id) on delete cascade,
  settings jsonb not null check (jsonb_typeof(settings)='object' and settings ? 'from'),
  ciphertext text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists sender_address on milk.team_senders (organization_id,(settings->>'from'));
alter table milk.mail_events add column if not exists sender_id uuid;
create index if not exists team_mail_recent on milk.mail_events(sender_id,created_at desc) where sender_id is not null;
create index if not exists linked_senders on milk.app_services ((settings->>'senderId')) where service='email';
revoke all on milk.team_senders from public;
`;
