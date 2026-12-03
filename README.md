# NetVault NOC

NetVault NOC is a network device inventory, telemetry polling, automated configuration backup, golden baseline drift detection, and peer-reviewed change approval platform.

## Architecture

- **Backend (`server.ts`, `src/server/`)**: Express + TypeScript REST API, SQLite (`better-sqlite3`) with incremental migrations, AES-256-GCM encrypted device credential vault, JWT Bearer authentication (`admin` and `read-only` roles), and a 120-second background polling scheduler.
- **Frontend (`src/`)**: React + Vite + Tailwind CSS NOC operations dashboard.
- **Python Reference Stack (`python_backend/`)**: FastAPI + PostgreSQL + Netmiko/SNMP + Celery reference implementation inspectable directly inside the dashboard.

## Core Features

1. **Device Inventory & Encrypted Vault**
   - Stores hostname, management IP, vendor (`cisco_ios`, `cisco_nxos`, `arista_eos`, `juniper_junos`), site, model, SSH/SNMP ports, and AES-256-GCM encrypted SSH/SNMP credentials (never exposed in API responses).
2. **120s Telemetry Polling & Threshold Alerts**
   - Polls CPU %, memory %, uptime, and interface operational status every 120 seconds with timeout isolation (`poll_timeout` alerts) and threshold alerting (`CPU > 90%`, `Memory > 90%`, `interface_down`).
3. **Config Backups & Version Diffs**
   - Captures SHA-256 deduplicated running config snapshots on scheduled polls and manual triggers with line-by-line version diffs.

## Phase 1: Golden Config & Drift Detection

- **Golden Baselines**: Admins can mark any device backup snapshot as a device's golden config (`POST /api/devices/:id/golden`) or assign one baseline across a group of devices (`POST /api/golden-configs/assign-group`).
- **Noise-Filtered Comparison**: Every scheduled and manual backup evaluates the running config against its golden baseline while ignoring timestamps, `"Building configuration..."`, `"Current configuration : ... bytes"`, uptime lines, and configurable global ignore-regex patterns (`GET/PATCH /api/settings/ignore-rules`).
- **Compliance States & Alerting**: Devices report `IN SYNC`, `DRIFTED`, or `NO GOLDEN SET`. Transitioning into `DRIFTED` opens a `config_drift` alert once (avoiding duplicate alerts on subsequent drifted polls) and auto-acknowledges it when returning to `IN SYNC`.
- **Drift Detail View**: Side-by-side baseline vs. running diff highlighting removed lines in red and added lines in green, plus **Accept as new golden** and **Remediate to golden** (creating a Phase 2 Change Request).

## Phase 2: Change Approval Workflow & Audit Log

- **Mandatory Change Requests**: Config pushes, snapshot restores, and golden remediations always create a `PENDING` Change Request (`POST /api/change-requests`) with target device(s), payload, pre-flight diff preview, reason, and `requested_by`.
- **Status Lifecycle**: `PENDING` → `APPROVED` / `REJECTED` → `EXECUTING` → `SUCCESS` / `FAILED` / `ROLLED_BACK`.
- **No Self-Approval Guard**: Enforced server-side — the requester cannot approve their own Change Request unless the **Emergency** flag is explicitly enabled, which permits self-approval while writing an elevated `change_request.emergency_self_approve` record to `audit_log`.
- **Role Enforcement**: Only `admin` users can create, approve, reject, execute, or roll back changes; `read-only` users can only inspect requests, diffs, and logs.
- **Execution, Post-Change Backup & Rollback**: Executes pushes via SSH/Netmiko or **Mock / Simulated Device Mode** (supporting hardware-free demos including `timeout` and `config_drift` simulation profiles), captures a post-change backup + re-evaluates drift, and supports rollback to pre-change snapshots.

## Database Migrations

Migrations are applied automatically via `schema_migrations` on startup:
- `001_golden_and_drift`: `golden_configs`, `drift_results`, `devices.golden_config_id`, `devices.drift_status`, `config_drift` alert type.
- `002_change_requests_and_audit`: `change_requests`, `audit_log`.
- `003_cr_pre_change_backups`: `change_requests.pre_change_backups_json` for deterministic rollback.

## Environment Variables

See `.env.example`:
- `ADMIN_BOOTSTRAP_PASS` (optional): Required passphrase on initial admin setup if set.
- `JWT_SECRET` (optional): Signing secret for HS256 JWT tokens.
- `CREDENTIAL_ENCRYPTION_KEY` (optional): Secret for AES-256-GCM vault encryption.
- `POLL_INTERVAL_SECONDS` (default `120`), `CPU_ALERT_THRESHOLD` (`90`), `MEMORY_ALERT_THRESHOLD` (`90`).

## Running & Testing

```bash
# Install dependencies
npm install

# Run full development server (Express API + Vite SPA on port 3000)
npm run dev

# Run TypeScript typecheck
npm run lint

# Run Vitest unit suite (polling, auth, drift ignore rules, approval workflow & transitions)
npm test

# Production build & start
npm run build
npm start
```
