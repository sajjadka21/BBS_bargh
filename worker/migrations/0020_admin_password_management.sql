-- Independent password controls for My Bills and My Outage.

CREATE TABLE IF NOT EXISTS service_password_settings (
    service_key TEXT PRIMARY KEY,
    is_enabled INTEGER NOT NULL DEFAULT 1,
    password_hash TEXT NOT NULL DEFAULT '',
    password_salt TEXT NOT NULL DEFAULT '',
    password_iterations INTEGER NOT NULL DEFAULT 120000,
    password_version INTEGER NOT NULL DEFAULT 1,
    uses_legacy_env INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT NOT NULL DEFAULT 'migration',
    updated_at TEXT NOT NULL,
    CHECK (service_key IN ('special_lookup', 'personal_outage')),
    CHECK (is_enabled IN (0, 1)),
    CHECK (uses_legacy_env IN (0, 1)),
    CHECK (password_iterations >= 10000),
    CHECK (password_version >= 1)
);

INSERT OR IGNORE INTO service_password_settings
    (service_key, is_enabled, password_hash, password_salt,
     password_iterations, password_version, uses_legacy_env,
     updated_by, updated_at)
VALUES
    ('special_lookup', 1, '', '', 120000, 1, 1, 'migration',
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('personal_outage', 1, '', '', 120000, 1, 1, 'migration',
     strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE IF NOT EXISTS service_password_grants (
    telegram_user_id TEXT NOT NULL,
    service_key TEXT NOT NULL,
    password_version INTEGER NOT NULL,
    authorized_at TEXT NOT NULL,
    PRIMARY KEY (telegram_user_id, service_key),
    CHECK (service_key IN ('special_lookup', 'personal_outage'))
);

INSERT OR IGNORE INTO service_password_grants
    (telegram_user_id, service_key, password_version, authorized_at)
SELECT telegram_user_id, 'special_lookup', 1,
       COALESCE(authorized_at, last_seen_at)
FROM telegram_users
WHERE is_authorized = 1;

INSERT OR IGNORE INTO service_password_grants
    (telegram_user_id, service_key, password_version, authorized_at)
SELECT telegram_user_id, 'personal_outage', 1,
       COALESCE(authorized_at, last_seen_at)
FROM telegram_users
WHERE is_authorized = 1;

CREATE INDEX IF NOT EXISTS idx_service_password_grants_service
    ON service_password_grants (service_key, password_version);

CREATE TABLE IF NOT EXISTS service_password_attempts (
    telegram_user_id TEXT NOT NULL,
    service_key TEXT NOT NULL,
    failed_attempts INTEGER NOT NULL DEFAULT 0,
    window_started_at TEXT,
    locked_until TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (telegram_user_id, service_key),
    CHECK (service_key IN ('special_lookup', 'personal_outage')),
    CHECK (failed_attempts >= 0)
);

CREATE INDEX IF NOT EXISTS idx_service_password_attempts_lock
    ON service_password_attempts (service_key, locked_until);

CREATE TABLE IF NOT EXISTS service_password_flows (
    telegram_user_id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    service_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (service_key IN ('special_lookup', 'personal_outage'))
);

CREATE TABLE IF NOT EXISTS admin_password_change_flows (
    admin_telegram_user_id TEXT PRIMARY KEY,
    chat_id TEXT NOT NULL,
    service_key TEXT NOT NULL,
    state TEXT NOT NULL,
    first_password_hash TEXT NOT NULL DEFAULT '',
    first_password_salt TEXT NOT NULL DEFAULT '',
    password_iterations INTEGER NOT NULL DEFAULT 120000,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (service_key IN ('special_lookup', 'personal_outage')),
    CHECK (state IN ('awaiting_first', 'awaiting_confirmation'))
);

CREATE TABLE IF NOT EXISTS admin_password_audit (
    id TEXT PRIMARY KEY,
    admin_telegram_user_id TEXT NOT NULL,
    service_key TEXT NOT NULL,
    action_type TEXT NOT NULL,
    previous_enabled INTEGER NOT NULL,
    new_enabled INTEGER NOT NULL,
    previous_version INTEGER NOT NULL,
    new_version INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    CHECK (service_key IN ('special_lookup', 'personal_outage')),
    CHECK (action_type IN ('enable', 'disable', 'change_password')),
    CHECK (previous_enabled IN (0, 1)),
    CHECK (new_enabled IN (0, 1))
);

CREATE INDEX IF NOT EXISTS idx_admin_password_audit_created
    ON admin_password_audit (created_at DESC);
