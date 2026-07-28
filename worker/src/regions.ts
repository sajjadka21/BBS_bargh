import { normalizePersianText } from "./persian";
import type { D1Database } from "./types";
import type { SpecialLookupRequest } from "./special-requests";
import type { SpecialOutageRow } from "./special-outages";

export type RegionCatalogStatus =
  | "observed"
  | "approved"
  | "disabled"
  | "rejected";

export interface ProviderRegionObservation {
  province: string;
  county: string;
  region: string;
  company_code: string;
  location_code: string;
  source: string;
  evidence: string;
}

export interface RegionBillDiagnostic {
  request_id: string;
  bill_id_last4: string;
  request_province: string;
  request_county: string;
  provider_province: string;
  provider_county: string;
  provider_region: string;
  provider_region_source: string;
  last_fetch_status: string;
  last_error: string;
  last_fetched_at: string | null;
}

export interface RegionCatalogRecord {
  region_id: string;
  region_key: string;
  province_label: string;
  county_label: string;
  region_source: string;
  source_region_label: string;
  source_evidence: string;
  status: RegionCatalogStatus;
  linked_province_key: string | null;
  linked_city_key: string | null;
  first_seen_at: string;
  last_seen_at: string;
  first_fetch_at: string | null;
  last_fetch_at: string | null;
  fetch_success_count: number;
  fetch_failure_count: number;
  first_outage_at: string | null;
  last_outage_at: string | null;
  approved_at: string | null;
  approved_by: string;
  decision_note: string;
  created_at: string;
  updated_at: string;
  bill_count: number;
  user_count: number;
  outage_count: number;
}

export interface RegionCatalogAuditRecord {
  id: string;
  region_id: string;
  admin_telegram_user_id: string;
  action_type: string;
  previous_status: RegionCatalogStatus;
  new_status: RegionCatalogStatus;
  linked_province_key: string | null;
  linked_city_key: string | null;
  note: string;
  created_at: string;
}

const REGION_COLUMNS = [
  "r.region_id",
  "r.region_key",
  "r.province_label",
  "r.county_label",
  "r.region_source",
  "r.source_region_label",
  "r.source_evidence",
  "r.status",
  "r.linked_province_key",
  "r.linked_city_key",
  "r.first_seen_at",
  "r.last_seen_at",
  "r.first_fetch_at",
  "r.last_fetch_at",
  "r.fetch_success_count",
  "r.fetch_failure_count",
  "r.first_outage_at",
  "r.last_outage_at",
  "r.approved_at",
  "r.approved_by",
  "r.decision_note",
  "r.created_at",
  "r.updated_at",
  "COUNT(DISTINCT l.request_id) AS bill_count",
  "COUNT(DISTINCT l.telegram_user_id) AS user_count",
  "COUNT(DISTINCT o.request_id || ':' || o.outage_key) AS outage_count",
].join(", ");

function cleanRegionLabel(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 80);
}

function normalizedRegionPart(value: string): string {
  return normalizePersianText(cleanRegionLabel(value))
    .replaceAll("ي", "ی")
    .replaceAll("ك", "ک")
    .replace(/[\u200c\u200d\u2060\u00ad\s_‐-‒–—―-]+/g, " ")
    .trim();
}

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value),
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function regionIdentity(
  providerRegion: ProviderRegionObservation,
): Promise<{
  regionId: string;
  regionKey: string;
  provinceLabel: string;
  countyLabel: string;
} | null> {
  const provinceLabel = cleanRegionLabel(providerRegion.province);
  const countyLabel = cleanRegionLabel(providerRegion.county);
  const provinceKey = normalizedRegionPart(provinceLabel);
  const countyKey = normalizedRegionPart(countyLabel);
  const companyCode = cleanRegionLabel(providerRegion.company_code)
    .replace(/[^0-9A-Za-z_-]+/g, "");
  const locationCode = cleanRegionLabel(providerRegion.location_code)
    .replace(/[^0-9A-Za-z_-]+/g, "");

  // A catalog item must have the direct city/area label returned by the
  // provider. A distribution-company label alone is not a city/area.
  if (countyKey.length < 2) {
    return null;
  }

  // Stable provider codes are the primary identity. Labels remain editable
  // presentation data and may change without creating a duplicate region.
  const regionKey = companyCode && locationCode
    ? `bargheman\u001f${companyCode}\u001f${locationCode}`
    : provinceKey.length >= 2
      ? `${provinceKey}\u001f${countyKey}`
      : `\u001f${countyKey}`;
  const digest = await sha256(regionKey);
  return {
    regionId: digest.slice(0, 24),
    regionKey,
    provinceLabel,
    countyLabel,
  };
}

async function ensureRegion(
  db: D1Database,
  providerRegion: ProviderRegionObservation,
  seenAt: string,
): Promise<RegionCatalogRecord | null> {
  const province = cleanRegionLabel(providerRegion.province);
  const county = cleanRegionLabel(providerRegion.county);
  const identity = await regionIdentity({
    ...providerRegion,
    province,
    county,
  });
  if (!identity) return null;

  await db.prepare(
    "INSERT INTO region_catalog " +
      "(region_id, region_key, province_label, county_label, region_source, " +
      "source_region_label, source_evidence, status, first_seen_at, " +
      "last_seen_at, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, 'provider_output', ?, ?, 'observed', ?, ?, ?, ?) " +
      "ON CONFLICT(region_key) DO UPDATE SET " +
      "province_label = excluded.province_label, " +
      "county_label = excluded.county_label, " +
      "region_source = 'provider_output', " +
      "source_region_label = excluded.source_region_label, " +
      "source_evidence = excluded.source_evidence, " +
      "last_seen_at = excluded.last_seen_at, " +
      "updated_at = excluded.updated_at",
  ).bind(
    identity.regionId,
    identity.regionKey,
    identity.provinceLabel,
    identity.countyLabel,
    cleanRegionLabel(providerRegion.region),
    providerRegion.evidence.slice(0, 4000),
    seenAt,
    seenAt,
    seenAt,
    seenAt,
  ).run();

  return getRegionCatalog(db, identity.regionId);
}

export async function recordRegionFetchObservation(
  db: D1Database,
  request: SpecialLookupRequest,
  fetchedAt: string,
  succeeded: boolean,
  outages: SpecialOutageRow[],
  providerRegion: ProviderRegionObservation,
): Promise<RegionCatalogRecord | null> {
  const province = cleanRegionLabel(providerRegion.province);
  const county = cleanRegionLabel(providerRegion.county);
  const regionLabel = cleanRegionLabel(providerRegion.region);
  const companyCode = cleanRegionLabel(providerRegion.company_code);
  const locationCode = cleanRegionLabel(providerRegion.location_code);
  const source = cleanRegionLabel(providerRegion.source);
  const evidence = providerRegion.evidence.slice(0, 4000);

  await db.prepare(
    "UPDATE special_lookup_requests SET provider_province = ?, " +
      "provider_county = ?, provider_region = ?, provider_region_source = ?, " +
      "provider_region_evidence = ? WHERE request_id = ?",
  ).bind(
    province,
    county,
    regionLabel,
    source,
    evidence,
    request.request_id,
  ).run();

  const region = await ensureRegion(
    db,
    {
      province,
      county,
      region: regionLabel,
      company_code: companyCode,
      location_code: locationCode,
      source,
      evidence,
    },
    fetchedAt,
  );
  if (!region) return null;

  const statements = [
    db.prepare(
      "INSERT INTO region_bill_links " +
        "(request_id, region_id, telegram_user_id, first_seen_at, last_seen_at) " +
        "VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(request_id) DO UPDATE SET " +
        "first_seen_at = CASE " +
        "WHEN region_bill_links.region_id = excluded.region_id " +
        "THEN region_bill_links.first_seen_at ELSE excluded.first_seen_at END, " +
        "region_id = excluded.region_id, " +
        "telegram_user_id = excluded.telegram_user_id, " +
        "last_seen_at = excluded.last_seen_at",
    ).bind(
      request.request_id,
      region.region_id,
      request.telegram_user_id,
      fetchedAt,
      fetchedAt,
    ),
    db.prepare(
      "UPDATE region_catalog SET " +
        "last_seen_at = ?, " +
        "first_fetch_at = COALESCE(first_fetch_at, ?), " +
        "last_fetch_at = ?, " +
        "fetch_success_count = fetch_success_count + ?, " +
        "fetch_failure_count = fetch_failure_count + ?, " +
        "first_outage_at = CASE " +
        "WHEN ? > 0 THEN COALESCE(first_outage_at, ?) ELSE first_outage_at END, " +
        "last_outage_at = CASE " +
        "WHEN ? > 0 THEN ? ELSE last_outage_at END, " +
        "updated_at = ? WHERE region_id = ?",
    ).bind(
      fetchedAt,
      fetchedAt,
      fetchedAt,
      succeeded ? 1 : 0,
      succeeded ? 0 : 1,
      outages.length,
      fetchedAt,
      outages.length,
      fetchedAt,
      fetchedAt,
      region.region_id,
    ),
    db.prepare(
      "UPDATE special_lookup_requests SET observed_region_id = ?, " +
        "observed_province = ?, observed_county = ? WHERE request_id = ?",
    ).bind(
      region.region_id,
      region.province_label,
      region.county_label,
      request.request_id,
    ),
  ];

  if (succeeded) {
    for (const outage of outages) {
      statements.push(
        db.prepare(
          "INSERT INTO region_outage_observations " +
            "(region_id, request_id, outage_key, first_seen_at, last_seen_at) " +
            "VALUES (?, ?, ?, ?, ?) " +
            "ON CONFLICT(region_id, request_id, outage_key) DO UPDATE SET " +
            "last_seen_at = excluded.last_seen_at",
        ).bind(
          region.region_id,
          request.request_id,
          outage.outage_key,
          fetchedAt,
          fetchedAt,
        ),
      );
    }
  }

  await db.batch(statements);
  await db.prepare(
    "DELETE FROM region_catalog WHERE status = 'observed' " +
      "AND region_source = 'legacy_user_input' " +
      "AND NOT EXISTS (SELECT 1 FROM region_bill_links l " +
      "WHERE l.region_id = region_catalog.region_id) " +
      "AND NOT EXISTS (SELECT 1 FROM region_outage_observations o " +
      "WHERE o.region_id = region_catalog.region_id)",
  ).run();
  await db.prepare(
    "DELETE FROM region_catalog WHERE status = 'observed' " +
      "AND region_source = 'provider_output' " +
      "AND NOT EXISTS (SELECT 1 FROM region_bill_links l " +
      "WHERE l.region_id = region_catalog.region_id)",
  ).run();
  return getRegionCatalog(db, region.region_id);
}

function parseRegionRecord(
  row: Record<string, unknown>,
): RegionCatalogRecord {
  return {
    region_id: String(row.region_id),
    region_key: String(row.region_key),
    province_label: String(row.province_label),
    county_label: String(row.county_label),
    region_source: String(row.region_source ?? "legacy_user_input"),
    source_region_label: String(row.source_region_label ?? ""),
    source_evidence: String(row.source_evidence ?? ""),
    status: String(row.status) as RegionCatalogStatus,
    linked_province_key: row.linked_province_key
      ? String(row.linked_province_key)
      : null,
    linked_city_key: row.linked_city_key
      ? String(row.linked_city_key)
      : null,
    first_seen_at: String(row.first_seen_at),
    last_seen_at: String(row.last_seen_at),
    first_fetch_at: row.first_fetch_at ? String(row.first_fetch_at) : null,
    last_fetch_at: row.last_fetch_at ? String(row.last_fetch_at) : null,
    fetch_success_count: Number(row.fetch_success_count ?? 0),
    fetch_failure_count: Number(row.fetch_failure_count ?? 0),
    first_outage_at: row.first_outage_at ? String(row.first_outage_at) : null,
    last_outage_at: row.last_outage_at ? String(row.last_outage_at) : null,
    approved_at: row.approved_at ? String(row.approved_at) : null,
    approved_by: String(row.approved_by ?? ""),
    decision_note: String(row.decision_note ?? ""),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
    bill_count: Number(row.bill_count ?? 0),
    user_count: Number(row.user_count ?? 0),
    outage_count: Number(row.outage_count ?? 0),
  };
}

export async function getRegionCatalog(
  db: D1Database,
  regionId: string,
): Promise<RegionCatalogRecord | null> {
  const row = await db.prepare(
    `SELECT ${REGION_COLUMNS} FROM region_catalog r ` +
      "LEFT JOIN region_bill_links l ON l.region_id = r.region_id " +
      "LEFT JOIN region_outage_observations o ON o.region_id = r.region_id " +
      "WHERE r.region_id = ? GROUP BY r.region_id",
  ).bind(regionId).first<Record<string, unknown>>();

  return row ? parseRegionRecord(row) : null;
}

export async function listRegionCatalog(
  db: D1Database,
  limit = 60,
): Promise<RegionCatalogRecord[]> {
  const result = await db.prepare(
    `SELECT ${REGION_COLUMNS} FROM region_catalog r ` +
      "LEFT JOIN region_bill_links l ON l.region_id = r.region_id " +
      "LEFT JOIN region_outage_observations o ON o.region_id = r.region_id " +
      "GROUP BY r.region_id " +
      "ORDER BY CASE r.status " +
      "WHEN 'observed' THEN 0 WHEN 'approved' THEN 1 " +
      "WHEN 'disabled' THEN 2 ELSE 3 END, " +
      "r.last_seen_at DESC LIMIT ?",
  ).bind(limit).all<Record<string, unknown>>();

  return result.results.map(parseRegionRecord);
}

export async function listRegionBillDiagnostics(
  db: D1Database,
  regionId: string,
  limit = 5,
): Promise<RegionBillDiagnostic[]> {
  const result = await db.prepare(
    "SELECT r.request_id, r.bill_id_last4, r.province AS request_province, " +
      "r.county AS request_county, r.provider_province, r.provider_county, " +
      "r.provider_region, r.provider_region_source, r.last_fetch_status, " +
      "r.last_error, r.last_fetched_at FROM special_lookup_requests r " +
      "JOIN region_bill_links l ON l.request_id = r.request_id " +
      "WHERE l.region_id = ? ORDER BY r.last_fetched_at DESC LIMIT ?",
  ).bind(regionId, limit).all<RegionBillDiagnostic>();
  return result.results;
}

async function recordRegionAudit(
  db: D1Database,
  region: RegionCatalogRecord,
  adminTelegramUserId: string,
  actionType: string,
  newStatus: RegionCatalogStatus,
  linkedProvinceKey: string | null,
  linkedCityKey: string | null,
  note: string,
): Promise<void> {
  await db.prepare(
    "INSERT INTO region_catalog_audit " +
      "(id, region_id, admin_telegram_user_id, action_type, previous_status, " +
      "new_status, linked_province_key, linked_city_key, note, created_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    crypto.randomUUID().replaceAll("-", ""),
    region.region_id,
    adminTelegramUserId,
    actionType,
    region.status,
    newStatus,
    linkedProvinceKey,
    linkedCityKey,
    note.slice(0, 300),
    new Date().toISOString(),
  ).run();
}

export async function setRegionCatalogStatus(
  db: D1Database,
  regionId: string,
  status: RegionCatalogStatus,
  adminTelegramUserId: string,
  note = "",
): Promise<RegionCatalogRecord | null> {
  const region = await getRegionCatalog(db, regionId);
  if (!region) return null;

  const now = new Date().toISOString();
  const approved = status === "approved";
  await db.prepare(
    "UPDATE region_catalog SET status = ?, approved_at = ?, approved_by = ?, " +
      "decision_note = ?, updated_at = ? WHERE region_id = ?",
  ).bind(
    status,
    approved ? now : region.approved_at,
    approved ? adminTelegramUserId : region.approved_by,
    note.slice(0, 300),
    now,
    regionId,
  ).run();

  await recordRegionAudit(
    db,
    region,
    adminTelegramUserId,
    `status_${status}`,
    status,
    region.linked_province_key,
    region.linked_city_key,
    note,
  );

  return getRegionCatalog(db, regionId);
}

export async function linkRegionCatalogToCity(
  db: D1Database,
  regionId: string,
  provinceKey: string,
  cityKey: string,
  adminTelegramUserId: string,
  actionType = "link_city",
): Promise<RegionCatalogRecord | null> {
  const region = await getRegionCatalog(db, regionId);
  if (!region) return null;

  const now = new Date().toISOString();
  await db.prepare(
    "UPDATE region_catalog SET status = 'approved', linked_province_key = ?, " +
      "linked_city_key = ?, approved_at = ?, approved_by = ?, updated_at = ? " +
      "WHERE region_id = ?",
  ).bind(
    provinceKey,
    cityKey,
    now,
    adminTelegramUserId,
    now,
    regionId,
  ).run();

  await recordRegionAudit(
    db,
    region,
    adminTelegramUserId,
    actionType,
    "approved",
    provinceKey,
    cityKey,
    "",
  );

  return getRegionCatalog(db, regionId);
}

export async function listRegionCatalogAudit(
  db: D1Database,
  regionId: string,
  limit = 10,
): Promise<RegionCatalogAuditRecord[]> {
  const result = await db.prepare(
    "SELECT id, region_id, admin_telegram_user_id, action_type, " +
      "previous_status, new_status, linked_province_key, linked_city_key, " +
      "note, created_at FROM region_catalog_audit " +
      "WHERE region_id = ? ORDER BY created_at DESC LIMIT ?",
  ).bind(regionId, limit).all<RegionCatalogAuditRecord>();
  return result.results;
}
