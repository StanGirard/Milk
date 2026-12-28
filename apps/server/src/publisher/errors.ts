import { HTTPException } from "hono/http-exception";

export function fail(status: 400 | 403 | 404 | 409 | 413 | 429 | 502 | 503, code: string, message: string): never {
  throw new HTTPException(status, { res: Response.json({ error: { code, message } }, { status }) });
}
