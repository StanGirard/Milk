// The same immutable files may be previewed, published and later restored.
// Keep the original unique index compatible with a rolling server upgrade.
export const diagnostics = `
alter table milk.app_problems add column if not exists activation_version integer;
update milk.app_problems p set activation_version = coalesce((
  select max(h.version) from milk.activations h where h.app_id=p.app_id
    and h.revision_id=p.revision_id and h.created_at<=p.last_seen_at
),0) where p.activation_version is null;
alter table milk.app_problems alter column activation_version set default 0;
alter table milk.app_problems alter column activation_version set not null;
`;
