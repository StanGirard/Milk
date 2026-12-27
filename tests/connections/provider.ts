import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import type { TestContext } from "node:test";
import { Client } from "undici";

export const crispyName = "crispy_find_tenders";
export const tenders = {
  count: 1, tenders: [{
    opportunityId: "demo", externalId: null, title: null, buyer: null, deadline: null, daysLeft: null,
  }],
};

export async function provider(t: TestContext) {
  const state = {
    mode: "normal",
    duringList: async () => {},
    requests: 0,
    calls: [] as { authorization: string | undefined; name: string; args: unknown }[],
  };
  const sessions = new Map<string, string | undefined>();
  const server = createServer(async (req, res) => {
    const { authorization } = req.headers;
    if (req.method === "DELETE") {
      const id = String(req.headers["mcp-session-id"]);
      assert.equal(sessions.get(id), authorization);
      assert.ok(sessions.delete(id));
      res.writeHead(200).end();
      return;
    }
    state.requests++;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const rpc = JSON.parse(Buffer.concat(chunks).toString());
    assert.equal(req.method, "POST");
    assert.equal(req.url, "/mcp");
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers.accept, "application/json, text/event-stream");
    assert.equal(rpc.jsonrpc, "2.0");

    function json(result: object) {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: state.mode === "wrongId" ? 999 : rpc.id, result }));
    }
    function stream(result: object) {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(': ready\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\n');
      res.write('event: message\r\ndata: {"jsonrpc":"2.0",\r\n');
      res.write('data: "id":' + rpc.id + ',"result":' + JSON.stringify(result) + '}\r\n\r\n');
      // A terminal event must suffice even if the SSE response stays open.
    }

    if (rpc.method === "initialize") {
      if (state.mode === "redirect") {
        res.writeHead(307, { Location: "/unexpected" }).end();
        return;
      }
      if (state.mode === "unauthorized") {
        res.writeHead(401).end(authorization);
        return;
      }
      const id = randomUUID();
      sessions.set(id, authorization);
      res.setHeader("Mcp-Session-Id", id);
      json({ protocolVersion: "2025-06-18", capabilities: { tools: {} },
        serverInfo: { name: "synthetic", version: "1" } });
      return;
    }
    const session = String(req.headers["mcp-session-id"]);
    assert.ok(sessions.has(session) && sessions.get(session) === authorization);
    assert.equal(req.headers["mcp-protocol-version"], "2025-06-18");
    if (rpc.method === "notifications/initialized") {
      assert.equal(rpc.id, undefined);
      res.writeHead(202).end();
      return;
    }
    if (rpc.method === "tools/list") {
      if (!rpc.params.cursor) {
        const inputSchema = { type: "object" };
        json({ tools: [
          { name: "write", inputSchema, annotations: { readOnlyHint: false } },
          { name: "delete", inputSchema, annotations: { destructiveHint: true } },
          { name: "unsupported", inputSchema: { ...inputSchema, patternProperties: {} } },
        ], nextCursor: "second" });
        return;
      }
      assert.equal(rpc.params.cursor, "second");
      await state.duringList();
      const inputSchema = {
        type: "object", properties: { q: { type: "string", minLength: 2 } },
        required: ["q"], additionalProperties: false,
      };
      const outputSchema = {
        type: "object", properties: { total: { type: "integer" } }, required: ["total"],
      };
      stream({ tools: [
        { name: crispyName, inputSchema: { type: "object", properties: {
          [state.mode === "renamed" ? "days" : "deadline_within_days"]: { type: "number" },
        } }, annotations: { readOnlyHint: state.mode !== "write" } },
        { name: "lookup", inputSchema, outputSchema,
          annotations: state.mode === "hints" ? { readOnlyHint: true } : undefined,
          description: state.mode === "drift" ? "Changed definition" : "Find entries" },
      ], nextCursor: state.mode === "repeat" ? "second" : undefined });
      return;
    }
    assert.equal(rpc.method, "tools/call");
    const { name, arguments: args } = rpc.params;
    state.calls.push({ authorization, name, args });
    if (state.mode === "error") json({ isError: true, content: [{ type: "text", text: authorization }] });
    else if (state.mode === "large") json({ structuredContent: { value: "x".repeat(2100000) } });
    else if (state.mode === "echo") json({ structuredContent: { total: 1, value: authorization } });
    else if (state.mode === "invalid") json({ structuredContent: { total: "many" } });
    else if (state.mode === "empty") json({ structuredContent: { count: 0, tenders: [] } });
    else if (name === crispyName) stream({ structuredContent: { ...tenders, internal: "omit" } });
    else json({ content: [{ type: "text", text: JSON.stringify({ total: 2 }) }] });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    state,
    open(url: URL) {
      assert.equal(url.origin, "https://synthetic.example");
      return new Client("http://127.0.0.1:" + address.port);
    },
  };
}
