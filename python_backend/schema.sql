-- NetVault NOC PostgreSQL Schema (PostgreSQL 15+)

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    username VARCHAR(64) NOT NULL UNIQUE,
    email VARCHAR(160) NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role VARCHAR(20) NOT NULL CHECK (role IN ('admin', 'read-only')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS devices (
    id SERIAL PRIMARY KEY,
    hostname VARCHAR(128) NOT NULL UNIQUE,
    ip_address INET NOT NULL,
    vendor VARCHAR(32) NOT NULL CHECK (vendor IN ('cisco_ios', 'cisco_nxos', 'arista_eos', 'juniper_junos')),
    site VARCHAR(64) NOT NULL DEFAULT 'NYC-DC1',
    model VARCHAR(80) NOT NULL DEFAULT 'Managed Switch',
    ssh_port INTEGER NOT NULL DEFAULT 22,
    snmp_port INTEGER NOT NULL DEFAULT 161,
    username_enc TEXT NOT NULL,
    password_enc TEXT NOT NULL,
    enable_secret_enc TEXT NOT NULL DEFAULT '',
    snmp_community_enc TEXT NOT NULL DEFAULT '',
    polling_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    status VARCHAR(20) NOT NULL DEFAULT 'online' CHECK (status IN ('online', 'warning', 'critical', 'unreachable')),
    last_polled_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS telemetry_samples (
    id BIGSERIAL PRIMARY KEY,
    device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    cpu_pct NUMERIC(5, 2) NOT NULL,
    memory_pct NUMERIC(5, 2) NOT NULL,
    uptime_seconds BIGINT NOT NULL,
    interfaces_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    poll_duration_ms INTEGER NOT NULL,
    reachability VARCHAR(20) NOT NULL CHECK (reachability IN ('ok', 'timeout', 'auth_error', 'error')),
    error_message TEXT,
    polled_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_telemetry_device_time
    ON telemetry_samples (device_id, polled_at DESC);

CREATE TABLE IF NOT EXISTS config_backups (
    id BIGSERIAL PRIMARY KEY,
    device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    version_number INTEGER NOT NULL,
    config_text TEXT NOT NULL,
    sha256_hash CHAR(64) NOT NULL,
    byte_size INTEGER NOT NULL,
    trigger_type VARCHAR(20) NOT NULL CHECK (trigger_type IN ('scheduled', 'manual')),
    changed_from_prev BOOLEAN NOT NULL DEFAULT TRUE,
    captured_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (device_id, version_number)
);

CREATE TABLE IF NOT EXISTS alerts (
    id BIGSERIAL PRIMARY KEY,
    device_id INTEGER NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    metric_type VARCHAR(24) NOT NULL CHECK (metric_type IN ('cpu', 'memory', 'interface_down', 'poll_timeout')),
    severity VARCHAR(16) NOT NULL CHECK (severity IN ('warning', 'critical')),
    message TEXT NOT NULL,
    metric_value NUMERIC(7, 2),
    threshold_value NUMERIC(7, 2),
    status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged')),
    acknowledged_by VARCHAR(64),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    acknowledged_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_alerts_status_time
    ON alerts (status, created_at DESC);
