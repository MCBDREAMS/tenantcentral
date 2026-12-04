import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import type { ToolConfig } from "../config/types.js";
import { buildJobProgress, listJobProgress, RunNotFoundError } from "./progress.js";
import {
  enqueueMailboxJobs,
  readJsonBody,
  type MailboxJobRequest,
} from "./mailbox-jobs.js";
import { stampNow } from "./timestamps.js";

function withResponseStamp<T extends Record<string, unknown>>(body: T): T & { generatedAt: string; generatedAtLocal: string } {
  const s = stampNow();
  return { ...body, generatedAt: s.at, generatedAtLocal: s.atLocal };
}

export interface StatusServerOptions {
  config: ToolConfig;
  logDirectory: string;
  port?: number;
  host?: string;
  token: string;
}

function readBearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization || "";
  const m = /^Bearer\s+(.+)$/i.exec(h);
  if (m) return m[1]!.trim();
  const alt = req.headers["x-migration-status-token"];
  if (typeof alt === "string" && alt.trim()) return alt.trim();
  return null;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function unauthorized(res: ServerResponse): void {
  sendJson(
    res,
    401,
    withResponseStamp({
      error: "Unauthorized",
      hint: "Send Authorization: Bearer <TC_STATUS_API_TOKEN>",
    }),
  );
}

/** Lightweight pollable status API + mailbox-copy job trigger for Base44 (Graph transport). */
export function startStatusServer(opts: StatusServerOptions) {
  const port = opts.port ?? opts.config.statusApi.port;
  const host = opts.host ?? opts.config.statusApi.host;
  const token = opts.token;

  if (!token) {
    throw new Error("Status API token is required (set TC_STATUS_API_TOKEN or config statusApi.tokenEnv)");
  }

  const server = createServer((req, res) => {
    void (async () => {
      try {
        if (!req.url || !req.method) {
          sendJson(res, 400, withResponseStamp({ error: "Bad request" }));
          return;
        }

        if (req.method === "OPTIONS") {
          res.writeHead(204, {
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Migration-Status-Token",
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
          });
          res.end();
          return;
        }

        const url = new URL(req.url, `http://${host}:${port}`);

        // Health is unauthenticated for load balancers; it reveals no job data.
        if (req.method === "GET" && url.pathname === "/health") {
          sendJson(
            res,
            200,
            withResponseStamp({
              ok: true,
              service: "tenant-central-migration-status",
              endpoints: [
                "GET /health",
                "GET /v1/status",
                "GET /v1/status?runId=<id>",
                "GET /v1/status/:runId",
                "GET /v1/runs",
                "POST /v1/mailbox-jobs",
              ],
            }),
          );
          return;
        }

        const provided = readBearer(req);
        if (!provided || provided !== token) {
          unauthorized(res);
          return;
        }

        const isMailboxJobPost =
          req.method === "POST" &&
          (url.pathname === "/v1/mailbox-jobs" ||
            url.pathname === "/v1/mailbox-jobs/");
        if (isMailboxJobPost) {
          let body: MailboxJobRequest;
          try {
            body = (await readJsonBody(req)) as MailboxJobRequest;
          } catch (err) {
            sendJson(
              res,
              400,
              withResponseStamp({
                error: "Bad request",
                message: err instanceof Error ? err.message : String(err),
              }),
            );
            return;
          }

          // Spawns internal Graph mailbox-copy.
          const result = enqueueMailboxJobs(body || {}, opts.logDirectory);
          sendJson(res, result.accepted ? 202 : 400, withResponseStamp({ ...result }));
          return;
        }

        if (req.method !== "GET") {
          sendJson(res, 405, withResponseStamp({ error: "Method not allowed" }));
          return;
        }

        if (url.pathname === "/v1/status" || url.pathname === "/status") {
          const runId = url.searchParams.get("runId")?.trim() || undefined;
          try {
            const progress = buildJobProgress(opts.logDirectory, runId);
            sendJson(res, 200, progress);
          } catch (err) {
            if (err instanceof RunNotFoundError) {
              sendJson(
                res,
                404,
                withResponseStamp({
                  error: "Run not found",
                  runId: err.runId,
                  message: err.message,
                }),
              );
              return;
            }
            throw err;
          }
          return;
        }

        const match = /^\/v1\/status\/([^/]+)\/?$/.exec(url.pathname);
        if (match) {
          const runId = decodeURIComponent(match[1]!);
          try {
            const progress = buildJobProgress(opts.logDirectory, runId);
            sendJson(res, 200, progress);
          } catch (err) {
            if (err instanceof RunNotFoundError) {
              sendJson(
                res,
                404,
                withResponseStamp({
                  error: "Run not found",
                  runId: err.runId,
                  message: err.message,
                }),
              );
              return;
            }
            throw err;
          }
          return;
        }

        if (url.pathname === "/v1/runs") {
          const limit = Number(url.searchParams.get("limit") || "20");
          sendJson(
            res,
            200,
            withResponseStamp({ runs: listJobProgress(opts.logDirectory, limit) }),
          );
          return;
        }

        sendJson(
          res,
          404,
          withResponseStamp({
            error: "Not found",
            endpoints: [
              "GET /health",
              "GET /v1/status",
              "GET /v1/status?runId=<id>",
              "GET /v1/status/:runId",
              "GET /v1/runs",
              "POST /v1/mailbox-jobs",
            ],
          }),
        );
      } catch (err) {
        sendJson(
          res,
          500,
          withResponseStamp({ error: err instanceof Error ? err.message : String(err) }),
        );
      }
    })();
  });

  server.listen(port, host, () => {
    console.log(
      JSON.stringify({
        event: "status_server.listening",
        host,
        port,
        endpoints: [
          "/health",
          "/v1/status",
          "/v1/status/:runId",
          "/v1/runs",
          "POST /v1/mailbox-jobs",
        ],
        mailboxCopyTransport: "graph",
        logDirectory: resolve(opts.logDirectory),
      }),
    );
  });

  return server;
}
