// What a test runs on this machine: dbtruth started as a user starts it, a server on a free local port, and a stand-in
// for the Anthropic API that records every request made to it.

import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import type { AddressInfo, Server, Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TSX = import.meta.resolve("tsx");
const CLI = fileURLToPath(new URL("../src/cli.ts", import.meta.url));

/**
 * Runs `dbtruth <args>` as a user would, from cwd (an empty directory outside any repository unless given), without
 * blocking, so a fake server in this process can answer it. The environment holds no database URL and no API key
 * unless env gives one; a run that hangs is killed at 20 s.
 */
export async function command(args: string[], env: Record<string, string>, cwd = mkdtempSync(join(tmpdir(), "dbtruth-cli-"))): Promise<{ status: number | null; stdout: string; stderr: string }> {
  const base = { ...process.env, DATABASE_URL: "", ANTHROPIC_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", ANTHROPIC_MODEL: "" };
  const child = spawn(process.execPath, ["--import", TSX, CLI, ...args], { cwd, env: { ...base, ...env }, timeout: 20_000 });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const [status] = (await once(child, "close")) as [number | null];
  return { status, stdout, stderr };
}

/** Listens on a free local port and returns it. Connections still open are destroyed by `stop`. */
export async function listen(server: Server): Promise<{ port: number; stop: () => void }> {
  const sockets: Socket[] = [];
  server.on("connection", (socket: Socket) => sockets.push(socket));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const stop = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return { port: (server.address() as AddressInfo).port, stop };
}

export type ApiRequest = { method: string; url: string; body: string };

/**
 * A stand-in for the Anthropic API at a local base URL: it knows every model, and answers a message with 401, which
 * the SDK does not retry, so a run stops right after its first request and that request's body is recorded whole.
 */
export async function fakeApi(): Promise<{ baseUrl: string; requests: ApiRequest[]; stop: () => void }> {
  const requests: ApiRequest[] = [];
  const server = createHttpServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    requests.push({ method: request.method ?? "", url: request.url ?? "", body });
    const model = request.method === "GET";
    response.writeHead(model ? 200 : 401, { "content-type": "application/json" });
    response.end(
      JSON.stringify(
        model
          ? { type: "model", id: "claude-sonnet-5", display_name: "Claude Sonnet 5", created_at: "2026-01-01T00:00:00Z" }
          : { type: "error", error: { type: "authentication_error", message: "refused by the test" } },
      ),
    );
  });
  const { port, stop } = await listen(server);
  return { baseUrl: `http://127.0.0.1:${port}`, requests, stop };
}
