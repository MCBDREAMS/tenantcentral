import { createClientFromRequest } from "npm:@base44/sdk@0.8.54";
import { secrets } from "base44:runtime";

// Short poll only: Base44 functions are hard-capped at 5 minutes, so a status
// read must never hang on an unresponsive migration host.
const UPSTREAM_TIMEOUT_MS = 15000;
const MAX_RUN_ID_LENGTH = 200;

export default async function (req: Request): Promise<Response> {
  try {
    const base44 = createClientFromRequest(req);
    const user = await base44.auth
      .me()
      .catch((e) => (e.status === 401 ? null : Promise.reject(e)));
    if (!user) {
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    }

    // runId may arrive as ?runId=... or in a JSON body { runId }
    const requestUrl = new URL(req.url);
    let runId =
      requestUrl.searchParams.get("runId") || requestUrl.searchParams.get("run_id") || "";

    if (!runId && req.method !== "GET" && req.method !== "HEAD") {
      const body = await req.json().catch(() => ({}));
      runId = body?.runId || body?.run_id || "";
    }
    runId = String(runId || "").trim().slice(0, MAX_RUN_ID_LENGTH);

    // Secrets are read inside the handler: a missing secret must be a clean 500,
    // not a boot failure.
    const rawBase = String(secrets.get("MIGRATION_STATUS_BASE_URL") || "")
      .trim()
      .replace(/\/+$/, "");
    if (!rawBase) {
      return Response.json(
        {
          error:
            "MIGRATION_STATUS_BASE_URL is not configured. Set it to the public HTTPS base URL of the host running tc-migrate serve-status (for example https://status.example.com:38765).",
        },
        { status: 500 },
      );
    }
    if (!/^https:\/\//i.test(rawBase)) {
      return Response.json(
        {
          error:
            "MIGRATION_STATUS_BASE_URL must be a public https:// URL. Loopback or private addresses (127.0.0.1, localhost, 10.x, 192.168.x) are unreachable from Base44.",
        },
        { status: 500 },
      );
    }

    const token = String(secrets.get("TC_STATUS_API_TOKEN") || "").trim();
    if (!token) {
      return Response.json(
        { error: "TC_STATUS_API_TOKEN is not configured. Add the migration status API bearer token." },
        { status: 500 },
      );
    }

    // Query form: the server's /v1/status/<id> path returns the latest run
    // regardless of the id, so filtering goes through ?runId=.
    const target = runId
      ? `${rawBase}/v1/status?runId=${encodeURIComponent(runId)}`
      : `${rawBase}/v1/status`;

    let upstream: Response;
    try {
      upstream = await fetch(target, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
        cache: "no-store",
        signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
      });
    } catch (err) {
      const timedOut = err?.name === "TimeoutError" || err?.name === "AbortError";
      return Response.json(
        {
          error: timedOut
            ? `Migration status host did not respond within ${UPSTREAM_TIMEOUT_MS}ms`
            : `Could not reach migration status host: ${err?.message || "network error"}`,
          host: new URL(target).host,
          hint: "Check that serve-status is running on the migration host and that MIGRATION_STATUS_BASE_URL points to the correct directly reachable URL.",
        },
        { status: timedOut ? 504 : 502 },
      );
    }

    const raw = await upstream.text();
    let payload: unknown = null;
    try {
      payload = raw ? JSON.parse(raw) : null;
    } catch {
      payload = null;
    }

    if (!upstream.ok) {
      // Propagate the upstream status so the UI can distinguish 404 (unknown run)
      // from 401 (bad token) and 5xx (migration host problem).
      const status = upstream.status >= 400 && upstream.status <= 599 ? upstream.status : 502;
      return Response.json(
        {
          error: "Migration status API returned an error",
          upstreamStatus: upstream.status,
          detail:
            (payload && (payload.error || payload.message)) ||
            (raw ? raw.slice(0, 500) : upstream.statusText),
        },
        { status },
      );
    }

    if (payload === null) {
      return Response.json(
        { error: "Migration status API did not return JSON", detail: raw.slice(0, 500) },
        { status: 502 },
      );
    }

    return Response.json(payload as Record<string, unknown>);
  } catch (error) {
    console.error("[migrationStatus]", error?.message);
    return Response.json({ error: error?.message || "Unexpected error" }, { status: 500 });
  }
}