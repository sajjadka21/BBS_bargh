-- Add optional user consent flag for anonymously sharing feeder/neighborhood
-- outage schedules into approved region_catalog-linked cities.
ALTER TABLE special_lookup_requests
ADD COLUMN share_region_anonymously INTEGER NOT NULL DEFAULT 0
CHECK (share_region_anonymously IN (0, 1));
