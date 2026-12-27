// Bundle this SQL with the server, like the organization migration.
export const lifecycle = `
-- Run after 001, which reinstalls the strict guard earlier in this transaction.
-- History stays append-only for as long as its app exists. Deleting an app
-- names it for the current transaction, and only its own history can go.
-- Connectors and audit events keep the strict rule.
create or replace function milk.reject_mutation() returns trigger
language plpgsql as $$
declare
  deleting text := coalesce(current_setting('milk.deleting_app', true), '');
begin
  if tg_op = 'DELETE' and deleting <> '' and tg_table_name in ('revisions', 'activations') then
    if tg_level = 'STATEMENT' then return null; end if;
    if old.app_id = deleting then return old; end if;
  end if;
  raise exception 'cannot mutate append-only table %', tg_table_name using errcode = '55000';
end $$;

-- Audit events outlive their app and keep its opaque ID, which is never reused.
do $$
begin
  if exists (select from pg_constraint where conrelid = 'milk.audit'::regclass
             and conname = 'audit_app_id_fkey') then
    alter table milk.audit drop constraint audit_app_id_fkey;
  end if;
end $$;
`;
