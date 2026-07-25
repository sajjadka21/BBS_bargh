-- Observed bill regions, regional statistics, and administrator review.

ALTER TABLE special_lookup_requests
    ADD COLUMN observed_region_id TEXT NOT NULL DEFAULT '';

ALTER TABLE special_lookup_requests
    ADD COLUMN observed_province TEXT NOT NULL DEFAULT '';

ALTER TABLE special_lookup_requests
    ADD COLUMN observed_county TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS region_catalog (
    region_id TEXT PRIMARY KEY,
    region_key TEXT NOT NULL UNIQUE,
    province_label TEXT NOT NULL,
    county_label TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'observed'
        CHECK (status IN ('observed', 'approved', 'disabled', 'rejected')),
    linked_province_key TEXT,
    linked_city_key TEXT,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    first_fetch_at TEXT,
    last_fetch_at TEXT,
    fetch_success_count INTEGER NOT NULL DEFAULT 0,
    fetch_failure_count INTEGER NOT NULL DEFAULT 0,
    first_outage_at TEXT,
    last_outage_at TEXT,
    approved_at TEXT,
    approved_by TEXT NOT NULL DEFAULT '',
    decision_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_region_catalog_status_seen
    ON region_catalog (status, last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_region_catalog_city
    ON region_catalog (linked_city_key, status);

CREATE TABLE IF NOT EXISTS region_bill_links (
    request_id TEXT PRIMARY KEY,
    region_id TEXT NOT NULL,
    telegram_user_id TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    FOREIGN KEY (request_id)
        REFERENCES special_lookup_requests(request_id)
        ON DELETE CASCADE,
    FOREIGN KEY (region_id)
        REFERENCES region_catalog(region_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_region_bill_links_region
    ON region_bill_links (region_id, telegram_user_id);

CREATE TABLE IF NOT EXISTS region_outage_observations (
    region_id TEXT NOT NULL,
    request_id TEXT NOT NULL,
    outage_key TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (region_id, request_id, outage_key),
    FOREIGN KEY (region_id)
        REFERENCES region_catalog(region_id)
        ON DELETE CASCADE,
    FOREIGN KEY (request_id)
        REFERENCES special_lookup_requests(request_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_region_outage_observations_region
    ON region_outage_observations (region_id, last_seen_at DESC);

CREATE TABLE IF NOT EXISTS region_catalog_audit (
    id TEXT PRIMARY KEY,
    region_id TEXT NOT NULL,
    admin_telegram_user_id TEXT NOT NULL,
    action_type TEXT NOT NULL,
    previous_status TEXT NOT NULL,
    new_status TEXT NOT NULL,
    linked_province_key TEXT,
    linked_city_key TEXT,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    FOREIGN KEY (region_id)
        REFERENCES region_catalog(region_id)
        ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_region_catalog_audit_region
    ON region_catalog_audit (region_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_region_catalog_audit_created
    ON region_catalog_audit (created_at DESC);
