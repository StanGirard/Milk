import "../policy.js";
export { message, useLoad } from "../load.js";
import { z } from "zod";
import {
  ApiErrorSchema,
  routes,
  type ApiError,
  type Input,
  type Operation,
  type Output,
} from "../../../../packages/core/src/index.js";
import { organizationHeaders, reportStatus, RequestError } from "../api.js";

// Local Milk also serves HTTP on localhost, which z.httpUrl() excludes.
// These links must belong to the current control origin in all environments.
const localLink = z.url({ protocol: /^https?$/ }).refine((value) => {
  const url = URL.parse(value);
  return url?.origin === location.origin && !url.username && !url.password;
});
const frame = routes.frame.output.extend({ url: localLink });
const publicApp = routes.publicApp.output.extend({ url: localLink });
const activation = routes.promote.output.extend({ url: localLink });

export class FailureResponse extends RequestError {
  constructor(
    status: number,
    readonly error?: ApiError["error"],
  ) {
    super(status, error?.code);
  }
}

export async function call<K extends Operation>(
  operation: K,
  params: Record<string, string>,
  input: Input<K>,
  signal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<Output<K>> {
  const route = routes[operation];
  const path = route.path.replace(/:(\w+)/g, (_, key: string) => {
    const value = params[key];
    if (!value || value === "." || value === "..") throw new FailureResponse(400);
    return encodeURIComponent(value);
  });
  const parsed = route.input.safeParse(input);
  if (!parsed.success) throw new FailureResponse(400);
  const visitor = operation === "publicCard" || operation === "publicApp" || operation === "publicRuntime" ||
    operation === "unlockPublic" || operation === "lockPublic";
  const scope = visitor ? {} : organizationHeaders();
  const search = operation === "data" || operation === "senders" || operation === "buckets"
    ? new URLSearchParams(Object.entries(parsed.data).map(([k, v]) => [k, String(v)])).toString() : "";
  const response = await fetch(path + (search ? "?" + search : ""), {
    method: route.method,
    signal,
    cache: "no-store",
    // The visit cookie is HttpOnly. Public routes never resolve a Milk actor.
    credentials: operation === "publicCard" ? "omit" : "same-origin",
    // See request() in ../api.ts for the origin sent by Firefox and Safari.
    mode: "cors",
    redirect: "error",
    headers: {
      ...scope,
      ...(operation === "jobs" && { "X-Milk-Job-Health": "1" }),
      ...(["jobs", "runJob", "jobTests", "testJob", "scriptExample"].includes(operation) && { "X-Milk-Job-Diagnostics": "1" }),
      ...((operation === "appConfig" || operation === "detail" || operation === "publicAccess" ||
        operation === "setPublicAccess" || operation === "publicApp") && { "X-Milk-Visibility": "2" }),
      ...(route.method === "GET" ? {} : { "Content-Type": "application/json", ...headers }),
    },
    body: route.method === "GET" ? undefined : JSON.stringify(parsed.data),
  });
  if (!response.ok) {
    if (!visitor && !signal?.aborted) reportStatus(response.status, "X-Milk-Organization" in scope);
    const failure = ApiErrorSchema.safeParse(await response.json().catch(() => null));
    throw new FailureResponse(response.status, failure.data?.error);
  }
  const output =
    operation === "publicApp" ? publicApp : operation === "frame"
      ? frame
      : operation === "promote" || operation === "rollback" || operation === "starter" || operation === "createDraft" || operation === "editDraft"
        ? activation
        : route.output;
  return output.parse(await response.json()) as Output<K>;
}
