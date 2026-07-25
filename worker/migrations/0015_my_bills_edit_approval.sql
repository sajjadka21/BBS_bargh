-- My Bills metadata editing and admin-approved bill identifier changes.

ALTER TABLE special_lookup_flows
    ADD COLUMN target_request_id TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS special_bill_id_change_requests (
    change_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    telegram_user_id TEXT NOT NULL,
    chat_id TEXT NOT NULL,
    old_bill_id_last4 TEXT NOT NULL,
    new_bill_id_ciphertext TEXT NOT NULL,
    new_bill_id_hash TEXT NOT NULL,
    new_bill_id_last4 TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected')),
    admin_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT NOT NULL DEFAULT '',
    FOREIGN KEY (request_id)
        REFERENCES special_lookup_requests(request_id)
        ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_special_bill_change_pending_request
    ON special_bill_id_change_requests (request_id)
    WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_special_bill_change_status
    ON special_bill_id_change_requests (status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_special_bill_change_user
    ON special_bill_id_change_requests (telegram_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_special_bill_change_new_hash
    ON special_bill_id_change_requests (new_bill_id_hash, status);

CREATE TABLE IF NOT EXISTS special_bill_edit_events (
    event_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    telegram_user_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    old_value TEXT NOT NULL DEFAULT '',
    new_value TEXT NOT NULL DEFAULT '',
    actor_user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (request_id)
        REFERENCES special_lookup_requests(request_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_special_bill_edit_events_request
    ON special_bill_edit_events (request_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_special_bill_edit_events_user
    ON special_bill_edit_events (telegram_user_id, created_at DESC);
