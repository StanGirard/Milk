export const zones = `
create table if not exists milk.domain_zones (
  host text primary key,
  organization_id text not null references milk.organizations(id),
  challenge text not null,
  created_at timestamptz not null default now(),
  verified_at timestamptz
);
revoke all on milk.domain_zones from public;
create index if not exists domain_zones_org on milk.domain_zones(organization_id);
alter table milk.app_domains add column if not exists zone text references milk.domain_zones(host);
create index if not exists domains_zone on milk.app_domains(zone) where zone is not null;
`;
