-- Allow the HMAC-SHA-256 marker (0) while retaining PBKDF2 validation.

DROP TABLE IF EXISTS service_password_settings_v2;

CREATE TABLE service_password_settings_v2 (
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
    CHECK (
        password_iterations = 0
        OR password_iterations >= 10000
    ),
    CHECK (password_version >= 1)
);

INSERT INTO service_password_settings_v2 (
    service_key,
    is_enabled,
    password_hash,
    password_salt,
    password_iterations,
    password_version,
    uses_legacy_env,
    updated_by,
    updated_at
)
SELECT
    service_key,
    is_enabled,
    password_hash,
    password_salt,
    password_iterations,
    password_version,
    uses_legacy_env,
    updated_by,
    updated_at
FROM service_password_settings;

DROP TABLE service_password_settings;

ALTER TABLE service_password_settings_v2
RENAME TO service_password_settings;