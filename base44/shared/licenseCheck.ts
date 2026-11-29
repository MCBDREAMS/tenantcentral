/**
 * Server-side license entitlement check.
 *
 * The activation screen (LicenseGate) only runs in the browser, so a logged-in
 * user could reach the privileged backend functions without ever activating a
 * key. Every privileged action now re-checks entitlement here, against the
 * operator-issued License records — the browser gate is no longer the control.
 *
 * Policy:
 *   - No License records configured -> licensing is not in use, allow.
 *   - Otherwise an active, unexpired License record must exist.
 *   - A failed license read retries once, then denies (503): fail closed.
 *
 * Per-tenant coverage is intentionally not enforced here: an operator's license
 * commonly covers a set of tenants narrower than the console's tenant list, and
 * denying on that basis would take working tenants offline.
 */
export async function assertLicense(base44: any): Promise<Response | null> {
  let licenses: any[] | null = null;
  let readError: any = null;

  // One retry, then fail closed. An unreadable license store must never
  // authorize a privileged call — availability is not worth an open gate.
  for (let attempt = 0; attempt < 2 && licenses === null; attempt++) {
    try {
      licenses = await base44.asServiceRole.entities.License.list();
    } catch (e) {
      readError = e;
    }
  }

  if (!Array.isArray(licenses)) {
    console.error(
      "[licenseCheck] license lookup failed:",
      readError?.message || "unexpected response",
    );
    return Response.json(
      { error: "License check unavailable. Please retry in a moment." },
      { status: 503 },
    );
  }

  if (licenses.length === 0) return null;

  const today = new Date().toISOString().slice(0, 10);
  const hasValidLicense = licenses.some((l) => {
    if ((l.status || "active") !== "active") return false;
    return !l.expiry_date || String(l.expiry_date) >= today;
  });

  if (hasValidLicense) return null;

  return Response.json(
    { error: "Forbidden: no active license for this application" },
    { status: 403 },
  );
}