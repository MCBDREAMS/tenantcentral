# Tenant Central Migration Tool

Config-driven TypeScript toolkit for Tenant Central mailbox migration using an internal **Graph-only** flow with approval gating.

This is **original scaffolding** for Tenant Central — not a redistribution of vendor binaries or code. Do not run installer artifacts from this repo.

## Module map

| Module | Responsibility |
| --- | --- |
| `src/common` | Connection limits, TLS policy, hosted mailbox flags |
| `src/azure-auth` | Entra app registration wiring; secrets from **env only** |
| `src/mailbox-copy` | **Graph** mailbox copy: folders/messages, MIME create on target, ID map |
| `src/exchange-client` | Graph tokens, PowerShell session policy, mailbox-copy façade |
| `src/engine` | Jobs, Graph mailbox-copy, ID mapping, retries, **ApprovalRequest** gate |
| `src/console` | CLI entry (`doctor`, `mailbox-copy`, …) |
| `config/default.json` | Consolidated non-secret config |

## Security notes

- **TLS validation stays on** by default (`serverCertificateValidationDisabled: false`).
- **Client secrets never sit in JSON** — only env var *names* are in config.
- Migration jobs **require a valid approved `approvalRequestId`** before mailbox copy starts.
- **Per-run logs** (`*.jsonl` + `*.idmap.json`) under `logs/` (or `TC_MIGRATE_LOG_DIR`): batches, ID maps, retries/errors, timestamps, approval ID.

## Quick start

```bash
cd migration-tool
npm install
cp .env.example .env   # fill TC_* values locally; do not commit
npm run dev -- doctor
```

Commands:

- `doctor` — architecture + permission checklist (no network)
- `ps-plan` — PowerShell session limits for an external host
- `mailbox-copy <srcSmtp> <tgtSmtp> --approval <id> [--max-batches n] [--dry-discover]` — internal Graph mailbox copy + ID map
- `dry-run <srcSmtp> <tgtSmtp> --approval <id>` — alias of mailbox-copy with `--dry-discover`
- `status [run-id]` — print progress JSON from logs
- `serve-status [--port 38765]` — pollable HTTP status API for Base44 (Bearer `TC_STATUS_API_TOKEN`); `POST /v1/mailbox-jobs` enqueues `mailbox-copy`

### Status API (for Base44 dashboard polling)

```bash
export TC_STATUS_API_TOKEN='your-long-random-token'
npm run dev -- serve-status
# or: node dist/console/cli.js serve-status --port 38765
```

```bash
curl -s -H "Authorization: Bearer $TC_STATUS_API_TOKEN" \
  http://127.0.0.1:38765/v1/status
curl -s -H "Authorization: Bearer $TC_STATUS_API_TOKEN" \
  http://127.0.0.1:38765/v1/status/<run-id>
```

`GET /health` is unauthenticated. Job routes require the bearer token (or `X-Migration-Status-Token`).

## Next steps

1. Extend Graph mailbox-copy beyond mail/archives (calendar, contacts, tasks).
2. Bridge `approvalRequestId` to Tenant Central `approvalEngine` over Base44.
3. Port reusable pieces into `MCBDREAMS/tenantcentral` `migrationEngine` / shared packages.
4. Add certificate-based app auth (config already tracks `appCertificateValidTimeDays`).
5. Keep vendor installer / USB configs out of git (see root `.gitignore`).
