// A read-only fetch runs between two short transactions. Losing the worker
// leaves the occurrence due, so another worker can claim it after the lease.
export const jobClaims = `
alter table milk.jobs
  add column if not exists claim uuid,
  add column if not exists claim_until timestamptz;
`;
