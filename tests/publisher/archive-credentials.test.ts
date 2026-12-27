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
      'const link=isCli?issued.token:`${location.origin}/join#token=${encodeURIComponent(issued.token)}`;',
      'if (password==="") reset(); const get=token=>token.trim();',
    ].join("");
    for (const path of ["app.tsx", "assets/main.js", "chunk.mjs"]) {
      assert.equal(check(path, bundle).input[tree][path], encode(bundle));
    }
  });

  test(tree + " accepts standalone runtime references and TypeScript field declarations", () => {
    const runtime = [
      "token = currentToken;",
      "password = fields.password;",
      "accessToken = session?.token",
      "token=currentToken;",
      "token=currentToken",
      "password=fields.password",
    ].join("\n");
    const types = [
      "interface Login {",
      "  password: string;",
      "  token: Session.Token;",
      "  accessToken: string",
      "}",
    ].join("\n");
    for (const [path, text] of [["runtime.js", runtime], ["runtime.ts", runtime], ["types.ts", types]]) {
      assert.equal(check(path, text).input[tree][path], encode(text));
    }
    rejects("runtime.ts", runtime + '\ntoken = "example";');
    rejects("runtime.js", runtime + "\npassword = 123456;");
    rejects("types.ts", types + '\nconst config = { password: "example" };');
    rejects("runtime.js", "export API_KEY=example");
    rejects("runtime.ts", "token=" + "x".repeat(24));
    rejects("settings.yaml", "password: example");
    rejects("config.txt", "token = abc");
  });

  test(tree + " distinguishes dynamic templates from constant credentials", () => {
    const dynamic = [
      'const auth = {token:`${session.token}`, authorization:`Bearer ${getToken()}`};',
      'token = `${"prefix"}-${session.token}`;',
      'password = `prefix-${input.value}-suffix`;',
      'clientSecret = `escaped \\` delimiter ${value}`;',
    ].join("\n");
    assert.equal(check("auth.ts", dynamic).input[tree]["auth.ts"], encode(dynamic));
    for (const literal of [
      'token = `example`;', 'const auth = {password:`plain`};',
      'password = `\\${escaped}`;', 'token = `${"example"}`;',
      'token = `milk_cli_' + "x".repeat(24) + '${suffix}`;',
    ]) rejects("auth.ts", dynamic + "\n" + literal);
  });

  test(tree + " treats escaped quoted values consistently inside and outside templates", () => {
    for (const value of [String.raw`"a\"b"`, String.raw`'a\'b'`, String.raw`"a\\"`]) {
      rejects("auth.ts", "token = " + value + ";");
      const prefix = 'token = `${ ' + value + ' }';
      rejects("auth.ts", prefix + '`;');
      const dynamic = prefix + '${session.token}`;';
      assert.equal(check("auth.ts", dynamic).input[tree]["auth.ts"], encode(dynamic));
    }
  });

  test(tree + " checks the last interpolation after many constant segments", () => {
    const prefix = 'const auth = {token:`' + '${"part"}${1}'.repeat(16_384);
    rejects("auth.js", prefix + '`};');
    const dynamic = prefix + '${session.token}`};';
    assert.equal(check("auth.js", dynamic).input[tree]["auth.js"], encode(dynamic));
  });

  test(tree + " distinguishes long runtime identifiers from raw credential records", () => {
    const reference = "token=currentSessionAccessToken";
    const script = "function update(currentSessionAccessToken) {\n" + reference + "\n}";
    assert.equal(check("form.js", script).input[tree]["form.js"], encode(script));
    check("form.js", "user=loadUser()\n" + reference);
    rejects("form.js", "MODE=test\n" + reference + "\n");
    rejects("settings.ini", reference);
    rejects("settings.yaml", "- token: example");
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
    rejects("app.js", 'config["token"] = "example";');
    rejects("bundle.js", 'const url="/join#token=' + value + '";');
    rejects("bundle.js", "export API_KEY=" + value);
    rejects("settings.yaml", "config: {password: " + value + "}");
    rejects("settings.yaml", '- password: "example"');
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

test("only built JS accepts YAML parser marker constants, with all bytes still scanned", () => {
  const markers = 'const a="\x02",b="\x18",c="\x1f";';
  const chunk = (value: string | Buffer) => ({ "parser.js": encode(value) });
  const build = (value: string | Buffer) => ({
    ...archive, assets: { ...archive.assets, ...chunk(value) },
  });
  assert.deepEqual(validateArchive(build(markers)).input.assets, build(markers).assets);
  assert.throws(() => validateArchive({ ...archive, source: { ...archive.source, ...chunk(markers) } }));
  assert.throws(() => validateArchive({ ...archive, assets: { "index.html": encode(markers) } }));
  for (const suffix of [
    "\x02", 'const x="\x00";', 'const x="\x03";', 'const x="a\x18";', 'const token="example";',
  ]) assert.throws(() => validateArchive(build(markers + suffix)));
  assert.throws(() => validateArchive(build(Buffer.concat([Buffer.from(markers), Buffer.from([255])]))));
});
