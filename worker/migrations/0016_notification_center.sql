-- Notification center and city subscriptions.

CREATE TABLE IF NOT EXISTS user_city_subscriptions (
    telegram_user_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    city_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (telegram_user_id, city_key)
);

CREATE INDEX IF NOT EXISTS idx_user_city_subscriptions_city
    ON user_city_subscriptions (city_key, telegram_user_id);

CREATE TABLE IF NOT EXISTS city_notification_events (
    event_key TEXT PRIMARY KEY,
    city_key TEXT NOT NULL,
    snapshot_date TEXT NOT NULL,
    change_type TEXT NOT NULL,
    rows_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_city_notification_events_city_created
    ON city_notification_events (city_key, created_at);

CREATE TABLE IF NOT EXISTS notification_center_items (
    id TEXT PRIMARY KEY,
    telegram_user_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_notification_center_items_user_created
    ON notification_center_items (telegram_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS city_notification_deliveries (
    telegram_user_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    notification_id TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (telegram_user_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_city_notification_deliveries_notification
    ON city_notification_deliveries (notification_id);
