import assert from "node:assert/strict";
import { test } from "node:test";
import { HTTPException } from "hono/http-exception";
import { validateArchive } from "../../apps/server/src/publisher/archive.js";

const encode = (value: string | Buffer) => Buffer.from(value).toString("base64");
const manifest = { app: "notes", frontend: "web" };
const archive = {
  manifest,
  source: { "milk.yaml": encode(JSON.stringify(manifest)) },
  assets: { "index.html": encode("<main></main>") },
};

for (const tree of ["source", "assets"] as const) {
  function check(path: string, value: string | Buffer) {
    return validateArchive({ ...archive, [tree]: { ...archive[tree], [path]: encode(value) } });
  }

  function rejects(path: string, value: string | Buffer) {
    assert.throws(() => check(path, value), (error: unknown) =>
      error instanceof HTTPException && error.status === 400);
  }

  test(tree + " accepts schema calls, references and compiled form expressions unchanged", () => {
    const bundle = [
      'const schema=z.object({password:ke().min(1),token:wt.optional()});',
      'const fields={"password":form.password,accessToken:session?.token,token:currentToken};',
      'const token = readToken(), password = input.value;',
      'const field={autoComplete:e?"new-password":"current-password",type:"password"};',
      'if (password==="") reset(); const get=token=>token.trim();',
    ].join("");
    for (const path of ["app.tsx", "assets/main.js", "chunk.mjs"]) {
      assert.equal(check(path, bundle).input[tree][path], encode(bundle));
    }
  });

  test(tree + " rejects credential literals alongside valid expressions", () => {
    const value = "x".repeat(24);
    for (const literal of [
      'password:"short"', "'passwd':'abc'", '"token":"' + value + '"',
      'apiKey:`' + value + '`', 'clientSecret:"two words"', "refreshToken:123456",
      'access_token:"' + value + '"', 'authorization:"Basic example"',
    ]) rejects("bundle.js", "const fields={token:wt.optional()," + literal + "};");
    rejects("app.ts", "const MILK_SECRET = '" + value + "';");
    rejects("app.js", 'config.password = "abc";');
    rejects("bundle.js", 'const url="/join#token=' + value + '";');
    rejects("bundle.js", "export API_KEY=" + value);
    rejects("settings.yaml", "config: {password: " + value + "}");
    rejects("config.txt", "//example.org/:_authToken=" + value);
    rejects("data.json", JSON.stringify({ database_url: value }));
  });

  test(tree + " scans token signatures even in recognized binary files", () => {
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    check("logo.png", png);
    for (const prefix of ["milk_", "milk_cli_", "Bearer ", "ghp_"]) {
      const value = prefix + "x".repeat(24);
      rejects("notes.txt", value);
      rejects("logo.png", Buffer.concat([png, Buffer.from(value)]));
    }
    if (tree === "source") rejects("logo.jpg", png);
  });
}
