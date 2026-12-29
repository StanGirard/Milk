// Organization settings are opt-in per project. An explicit all_apps
// selection also covers future projects. No implicit grants on installation.
export const teamVariables = `
create table if not exists milk.team_variables (
  organization_id text not null references milk.organizations(id) on delete cascade,
  name text not null check (name ~ '^[A-Z][A-Z0-9_]{0,62}$'),
  value text not null,
  preview_value text,
  revision uuid not null default gen_random_uuid(),
  all_apps boolean not null default false,
  primary key (organization_id,name)
);
create table if not exists milk.variable_grants (
  organization_id text not null,
  name text not null,
  app_id text not null,
  primary key (organization_id,name,app_id),
  foreign key (organization_id,name) references milk.team_variables(organization_id,name) on delete cascade,
  foreign key (organization_id,app_id) references milk.apps(organization_id,id) on delete cascade
);
create index if not exists variable_grants_by_app on milk.variable_grants(app_id);
revoke all on milk.team_variables, milk.variable_grants from public;
`;
