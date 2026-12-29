import { readFile } from "node:fs/promises";
import { parseDocument, stringify } from "yaml";
import { FilesSchema, ManifestSchema, routes } from "../../../../packages/core/src/index.js";
import { blank } from "./blank.js";
import { validateArchive } from "./archive.js";
import { fail } from "./errors.js";

export function starterManifest(original: string, slug: string) {
  const document = parseDocument(original);
  if (document.errors.length || typeof document.get("app") !== "string") {
    fail(503, "STARTER_UNAVAILABLE", "Invalid starter manifest");
  }
  document.set("app", slug);
  const manifest = ManifestSchema.parse(document.toJS());
  if (manifest.app !== slug || manifest.frontend !== "web") {
    fail(503, "STARTER_UNAVAILABLE", "Unexpected starter manifest");
  }
  return { manifest, yaml: document.toString() };
}

// Instantiate only the bundled, editable source. The normal publisher still
// validates both trees, creates isolated storage and records the first version.
export async function starter(input: unknown) {
  const parsed = routes.starter.input.safeParse(input);
  if (!parsed.success) fail(400, "INVALID_INPUT", "Choose a starter and a valid app address");
  const { template, slug, balanceAction, slackAction, mode } = parsed.data;
  const treasury = template === "tresorerie";
  if (!treasury && (balanceAction || slackAction)) fail(400, "INVALID_INPUT", "Only tresorerie accepts action names");
  if (template === "vierge") {
    if (mode === "publish") fail(400, "INVALID_INPUT", "Start a blank app in the editor");
    return blank(slug, parsed.data.title ?? slug);
  }
  if (parsed.data.title !== undefined) fail(400, "INVALID_INPUT", "Only blank projects accept a title");
  if (treasury && mode === "publish") fail(409, "API_NOT_CONNECTED", "Create a draft first and review the Stripe access.");
  const balance = balanceAction ?? "stripe_solde";
  if (slackAction === balance) fail(400, "INVALID_INPUT", "Choose different actions for Stripe and Slack");
  const file = await readFile("dist/starters/" + template + ".json", "utf8")
    .catch(() => fail(503, "STARTER_UNAVAILABLE", "Starter unavailable"));
  const source = FilesSchema.parse(JSON.parse(file));
  const original = Buffer.from(source["milk.yaml"], "base64").toString("utf8");
  const { manifest, yaml } = starterManifest(original, slug);
  if (treasury) {
    const action = manifest.services?.jobs?.matin?.action;
    if (action?.type !== "stripe_balance" || !manifest.services) fail(503, "STARTER_UNAVAILABLE", "Missing Stripe job");
    action.api = balance;
    manifest.services.api = slackAction ? [balance, slackAction] : [balance];
    const fixtures = { [balance]: { available: [{ amount: 4821750, currency: "eur" }] },
      ...(slackAction && { [slackAction]: { sent: true, simulated: true } }) };
    source["milk/fixtures.json"] = Buffer.from(JSON.stringify({ $api: fixtures }, null, 2) + "\n").toString("base64");
    if (slackAction) {
      // Keep the literal call in the editable project for the analyzer and
      // the agent. Only a validated public action name is interpolated.
      const key = JSON.stringify(slackAction);
      const code = `export const slack = {
  action: ${key},
  send: text => milk.api.call(${key}, { text }, { method: "SLACK" }),
};
`;
      source["web/delivery.js"] = Buffer.from(code).toString("base64");
    }
  }
  source["milk.yaml"] = Buffer.from(treasury ? stringify(manifest) : yaml).toString("base64");
  const assets = Object.fromEntries(Object.entries(source)
    .filter(([name]) => name.startsWith("web/"))
    .map(([name, value]) => [name.slice(4), value]));
  return validateArchive({ manifest, source, assets, ...(treasury ? { mode: "draft" } : mode && { mode }) });
}
