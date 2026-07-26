-- Final three-hour city notification cycle and concurrent-delivery claims.

CREATE TABLE IF NOT EXISTS city_notification_claims (
    telegram_user_id TEXT NOT NULL,
    event_key TEXT NOT NULL,
    claim_token TEXT NOT NULL,
    claimed_at TEXT NOT NULL,
    PRIMARY KEY (telegram_user_id, event_key)
);

CREATE INDEX IF NOT EXISTS idx_city_notification_claims_token
    ON city_notification_claims (claim_token);

CREATE INDEX IF NOT EXISTS idx_city_notification_claims_time
    ON city_notification_claims (claimed_at);
