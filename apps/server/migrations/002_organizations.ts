// Bundle this SQL with the server. The local CLI distribution only ships
// the original metadata SQL file alongside the compiled entry point.
export const organizations = `
-- Run under the metadata lock. Seed once so admin renames survive restarts.
create table if not exists milk.organizations (
  id text primary key,
  name text not null,
  created_at timestamptz not null default now()
);
insert into milk.organizations(id, name)
values ('default', coalesce(nullif(current_setting('milk.organization_name', true), ''), 'Mon organisation'))
on conflict (id) do nothing;

-- Append columns for positional v1 inserts. A constant default also preserves
-- immutable connector records without firing UPDATE triggers.
do $$
declare
  relation text;
begin
  foreach relation in array array['workspace_members','invites','cli_tokens','apps','connectors','user_connections'] loop
    execute format('alter table milk.%I add column if not exists organization_id text
                    not null default ''default'' references milk.organizations(id)', relation);
    if exists (select from pg_constraint where conrelid = ('milk.' || relation)::regclass
               and contype = 'p' and conname = relation || '_pkey'
               and relation in ('workspace_members','connectors','user_connections')
               and array_length(conkey, 1) = case when relation = 'user_connections' then 2 else 1 end) then
      execute format('alter table milk.%I drop constraint %I, add primary key (organization_id, %s)',
                     relation, relation || '_pkey', case relation
                       when 'workspace_members' then 'user_id'
                       when 'connectors' then 'id'
                       else 'user_id, connector' end);
    end if;
  end loop;
end $$;
create index if not exists memberships_by_user on milk.workspace_members(user_id, created_at);
alter table milk.apps add column if not exists organization_access boolean not null default false;
alter table public."session" add column if not exists organization_id text references milk.organizations(id);

create table if not exists milk.app_domains (
  host text primary key,
  app_id text not null references milk.apps(id),
  challenge text not null,
  verified_at timestamptz,
  created_at timestamptz not null default now()
);
revoke all on milk.organizations, milk.app_domains from public;
`;
