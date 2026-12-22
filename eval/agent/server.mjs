// A read-only SQL tool over MCP (stdio), the same for both setups. One tool: query.
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
const pg = createRequire(import.meta.url)("pg");
const pool = new pg.Pool({ connectionString: process.env.BENCH_DB, max: 1, statement_timeout: 20000 });
const tools = [{ name: "query", description: "Run one read-only SQL statement on the project's Postgres database. Returns at most 200 rows as JSON.", inputSchema: { type: "object", properties: { sql: { type: "string" } }, required: ["sql"] } }];
const send = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
createInterface({ input: process.stdin }).on("line", async (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize") send(id, { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "db", version: "1" } });
  else if (method === "tools/list") send(id, { tools });
  else if (method === "tools/call") {
    try {
      const r = await pool.query(params.arguments.sql); const rows = (Array.isArray(r) ? r.at(-1) : r).rows;
      send(id, { content: [{ type: "text", text: JSON.stringify(rows.slice(0, 200)) + (rows.length > 200 ? `\n(${rows.length} rows, first 200 shown)` : "") }] });
    } catch (e) { send(id, { isError: true, content: [{ type: "text", text: String(e.message) }] }); }
  } else if (id !== undefined) send(id, {});
});
