import { createHash, hkdfSync } from "node:crypto";
import { CompactEncrypt, compactDecrypt } from "jose";
import { z } from "zod";
import { fail } from "./errors.js";

export const bearer = z.string().max(8192).regex(/^[a-zA-Z0-9._~+\/-]+=*$/);

export function vault(secret: string) {
  if (secret.length < 32) throw new Error("MILK_SECRET must be at least 32 characters");
  // Reassigning a binding, changing version or moving the endpoint all
  // require a fresh credential, even for a configured built-in.
  function key(actor: string, connector: string, url: string, organizationId: string) {
    // Preserve the original context only for credentials migrated into default.
    const context = organizationId === "default" ? [actor, connector, url] : [organizationId, actor, connector, url];
    const info = createHash("sha256").update(JSON.stringify(context)).digest();
    return new Uint8Array(hkdfSync("sha256", secret, "milk.connections.v1", info, 32));
  }
  return {
    seal(actor: string, connector: string, url: string, token: string, organizationId = "default") {
      return new CompactEncrypt(Buffer.from(token))
        .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
        .encrypt(key(actor, connector, url, organizationId));
    },
    async open(actor: string, connector: string, url: string, ciphertext: string, organizationId = "default") {
      try {
        const { plaintext } = await compactDecrypt(ciphertext, key(actor, connector, url, organizationId), {
          keyManagementAlgorithms: ["dir"], contentEncryptionAlgorithms: ["A256GCM"],
        });
        return bearer.parse(Buffer.from(plaintext).toString());
      } catch {
        fail("DISCONNECTED");
      }
    },
  };
}
