// Monitoring is independent of permission to dispatch and of the clock.
// Enabling a schedule again must earn a fresh scheduled receipt.
export const jobHealth = `
alter table milk.jobs
  add column if not exists expected boolean not null default true,
  add column if not exists resumed_at timestamptz;
`;
