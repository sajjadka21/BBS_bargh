-- Trust provider output for bill-region catalog identity and keep user-entered labels separate.

ALTER TABLE special_lookup_requests
    ADD COLUMN provider_province TEXT NOT NULL DEFAULT '';

ALTER TABLE special_lookup_requests
    ADD COLUMN provider_county TEXT NOT NULL DEFAULT '';

ALTER TABLE special_lookup_requests
    ADD COLUMN provider_region TEXT NOT NULL DEFAULT '';

ALTER TABLE special_lookup_requests
    ADD COLUMN provider_region_source TEXT NOT NULL DEFAULT '';

ALTER TABLE special_lookup_requests
    ADD COLUMN provider_region_evidence TEXT NOT NULL DEFAULT '';

ALTER TABLE region_catalog
    ADD COLUMN region_source TEXT NOT NULL DEFAULT 'legacy_user_input';

ALTER TABLE region_catalog
    ADD COLUMN source_region_label TEXT NOT NULL DEFAULT '';

ALTER TABLE region_catalog
    ADD COLUMN source_evidence TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_region_catalog_source_status
    ON region_catalog (region_source, status, last_seen_at DESC);

-- Rows produced only from the user's selected province/county and never backed by
-- a successful provider observation are not trusted catalog entries.
DELETE FROM region_bill_links
WHERE request_id IN (
    SELECT r.request_id
    FROM special_lookup_requests r
    JOIN region_bill_links l ON l.request_id = r.request_id
    JOIN region_catalog c ON c.region_id = l.region_id
    WHERE r.observed_region_id = ''
      AND c.status = 'observed'
      AND c.fetch_success_count = 0
);

DELETE FROM region_catalog
WHERE status = 'observed'
  AND region_source = 'legacy_user_input'
  AND fetch_success_count = 0
  AND NOT EXISTS (
      SELECT 1 FROM region_bill_links l
      WHERE l.region_id = region_catalog.region_id
  )
  AND NOT EXISTS (
      SELECT 1 FROM region_outage_observations o
      WHERE o.region_id = region_catalog.region_id
  );
