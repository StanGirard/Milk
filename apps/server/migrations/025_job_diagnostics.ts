// Existing reports keep their public error codes. Extra metadata lives
// separately so older servers can still parse the strict job_tests.result.
export const jobDiagnostics = `
alter table milk.job_runs
  add column if not exists diagnostic jsonb check (jsonb_typeof(diagnostic)='object');
alter table milk.job_tests
  add column if not exists diagnostic jsonb check (jsonb_typeof(diagnostic)='object');
`;
