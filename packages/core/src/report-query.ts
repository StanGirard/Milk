// Use one recipe for the Studio clipboard and both agent guides. A report may
// contain several sources and years of data. limit() runs after the row cap.
export function latestReportRead(table: string, job: string) {
  return `await milk.from(${JSON.stringify(table)}).select().eq("user_id", ${JSON.stringify("job/" + job)})` +
    '.order("created_at", { ascending: false }).range(0, 0)';
}
