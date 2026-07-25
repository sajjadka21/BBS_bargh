-- Global and per-user feature controls for notifications and personalization.

CREATE TABLE IF NOT EXISTS feature_controls (
    feature_key TEXT PRIMARY KEY,
    global_enabled INTEGER NOT NULL DEFAULT 1,
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    CHECK (feature_key IN ('notifications', 'personalization')),
    CHECK (global_enabled IN (0, 1))
);

INSERT OR IGNORE INTO feature_controls (
    feature_key,
    global_enabled,
    updated_by,
    updated_at
)
VALUES
    ('notifications', 1, 'migration', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
    ('personalization', 1, 'migration', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

CREATE TABLE IF NOT EXISTS user_feature_overrides (
    telegram_user_id TEXT NOT NULL,
    feature_key TEXT NOT NULL,
    override_mode TEXT NOT NULL DEFAULT 'inherit',
    updated_by TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (telegram_user_id, feature_key),
    CHECK (feature_key IN ('notifications', 'personalization')),
    CHECK (override_mode IN ('inherit', 'enabled', 'disabled'))
);

CREATE INDEX IF NOT EXISTS idx_user_feature_overrides_feature
    ON user_feature_overrides (feature_key, override_mode, telegram_user_id);

CREATE TABLE IF NOT EXISTS admin_feature_control_audit (
    id TEXT PRIMARY KEY,
    admin_telegram_user_id TEXT NOT NULL,
    action_scope TEXT NOT NULL,
    target_telegram_user_id TEXT,
    feature_key TEXT NOT NULL,
    previous_value TEXT NOT NULL,
    new_value TEXT NOT NULL,
    created_at TEXT NOT NULL,
    CHECK (action_scope IN ('global', 'user')),
    CHECK (feature_key IN ('notifications', 'personalization'))
);

CREATE INDEX IF NOT EXISTS idx_admin_feature_control_audit_created
    ON admin_feature_control_audit (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_feature_control_audit_target
    ON admin_feature_control_audit (
        target_telegram_user_id,
        feature_key,
        created_at DESC
    );
