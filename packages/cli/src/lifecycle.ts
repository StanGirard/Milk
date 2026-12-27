import { SlugSchema } from "../../core/src/index.js";
import { request } from "./api.js";
import { fail } from "./errors.js";
import { currentOrigin, unlink } from "./workflow.js";

function target(slug: string) {
  if (!SlugSchema.safeParse(slug).success) fail("INVALID_SLUG", "Expected the app slug, for example mon-app.");
  return currentOrigin();
}

// Refuse before contacting the server. A script must state its intent.
export async function destroy(slug: string, confirmed: boolean) {
  const origin = target(slug);
  if (!confirmed) {
    fail("CONFIRMATION_REQUIRED", `This permanently deletes ${slug} on ${origin} with its history and all its data. ` +
      "Repeat the command with --yes.");
  }
  await request(origin, "deleteApp", { confirm: slug }, slug);
  return { origin, slug, deleted: true, unlinked: unlink(origin, slug) };
}

export async function transfer(slug: string, email: string, confirmed: boolean) {
  const origin = target(slug);
  if (!confirmed) {
    fail("CONFIRMATION_REQUIRED", `This makes ${email} the owner of ${slug} on ${origin}. ` +
      "Only they can reverse it. Repeat the command with --yes.");
  }
  const { members } = await request(origin, "members", {});
  const member = members.find(item => !item.disabled && item.email.toLowerCase() === email.toLowerCase());
  if (!member) fail("MEMBER_NOT_FOUND", "Choose the email of an active member of this organization.");
  await request(origin, "transfer", { userId: member.id }, slug);
  return { origin, slug, owner: member.email };
}
