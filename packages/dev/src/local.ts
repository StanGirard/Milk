import { compose as production } from "../../../apps/server/src/composition/app.js";

// Cookies are scoped to hosts, not ports. Isolate sessions when two
// projects share localhost and leave unrelated cookies out of Better Auth.
export function compose(...args: Parameters<typeof production>) {
  const app = production(...args);
  const prefix = "milk_dev_" + args[0].port + "_";
  return { async fetch(request: Request) {
    // Let the production gateway reject mixed cookie/bearer requests.
    if (request.headers.has("authorization")) return app.fetch(request);
    const cookies = request.headers.get("cookie")?.split(/;\s*/)
      .filter(pair => pair.startsWith(prefix)).map(pair => pair.slice(prefix.length));
    if (cookies?.length) request.headers.set("cookie", cookies.join("; "));
    else request.headers.delete("cookie");
    const response = await app.fetch(request);
    const values = response.headers.getSetCookie();
    if (values.length) {
      response.headers.delete("set-cookie");
      for (const value of values) response.headers.append("set-cookie", prefix + value);
    }
    return response;
  } };
}
