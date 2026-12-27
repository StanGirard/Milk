// Credentials can appear in the console before Playwright reads the one-time dialog.
// Keep messages only during issuance and fail closed if we cannot check all of them.
export function consoleGuard(secrets: string[]) {
  let pending: string[] | undefined;
  let remaining = 0;
  let unsafe = false;

  function observe(text: string) {
    if (unsafe) return;
    if (secrets.some(value => text.includes(value))) {
      unsafe = true;
    } else if (pending) {
      if (pending.length >= 64 || text.length > remaining) {
        unsafe = true;
        return;
      }
      remaining -= text.length;
      pending.push(text);
    }
  }

  async function issue(read: () => Promise<string>, extract = (value: string) => value) {
    if (pending) throw new Error("Overlapping credential issuance");
    pending = [];
    remaining = 64 * 1024;
    try {
      const value = await read();
      const secret = extract(value);
      if (!secret) throw new Error("Missing issued credential");
      secrets.push(secret);
      if (pending.some(text => text.includes(secret))) unsafe = true;
      return value;
    } finally {
      pending = undefined;
    }
  }

  return { observe, issue, safe: () => !unsafe && !pending };
}
