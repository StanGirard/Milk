// A project can reserve its slug before any production environment exists.
// The existing live_activation FK continues to protect every live version.
export const drafts = `
alter table milk.apps add column if not exists draft_id text;
alter table milk.apps alter column revision_id drop not null;
alter table milk.apps drop constraint if exists apps_version_check;
do $$
begin
  if not exists (select from pg_constraint where conrelid='milk.apps'::regclass and conname='draft_pointer') then
    alter table milk.apps add constraint draft_pointer
      foreign key (id,draft_id) references milk.revisions(app_id,id) deferrable initially deferred;
    alter table milk.apps add constraint publication_state check (
      (version=0 and revision_id is null and draft_id is not null and not organization_access) or
      (version>0 and revision_id is not null and draft_id is null)
    );
  end if;
end $$;
alter table milk.revisions add column if not exists diagnostics jsonb check (jsonb_typeof(diagnostics)='array');
create index if not exists current_previews on milk.revisions (app_id,base_version,created_at desc);
`;
