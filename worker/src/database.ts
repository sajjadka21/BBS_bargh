import { normalizePersianText } from "./persian";
import type {
  AdminSystemStats,
  AdminUserFeatureRecord,
  AuthorizedPersonalProfile,
  ChatSession,
  CityNotificationSubscription,
  CitySyncStatus,
  D1Database,
  FeatureControlAuditRecord,
  FeatureControlStatus,
  FeatureKey,
  FeatureOverrideMode,
  NormalizedOutage,
  NormalizedOutageObservation,
  NotificationBatch,
  NotificationCenterItem,
  NotificationCenterPayload,
  OutageRow,
  PendingCityNotificationEvent,
  PendingCitySnapshot,
  PasswordFailureState,
  PersonalOutageProfile,
  PersonalizationFlow,
  PersonalMatchMode,
  TelegramUser,
  TelegramUserRecord,
  UserFeatureStatus,
} from "./types";

interface NotificationBatchRecord {
  id: string;
  chat_id: string;
  city_key: string;
  rows_json: string;
  created_at: string;
}

interface PendingCityNotificationEventRecord {
  telegram_user_id: string;
  chat_id: string;
  event_key: string;
  city_key: string;
  snapshot_date: string;
  change_type: string;
  rows_json: string;
  created_at: string;
}

interface NotificationCenterItemRecord {
  id: string;
  telegram_user_id: string;
  chat_id: string;
  payload_json: string;
  created_at: string;
  read_at: string | null;
}

const OUTAGE_COLUMNS =
  "city_key, outage_key, address, outage_type, from_time, to_time, " +
  "outage_date, outage_numbers, source_city_ids, fetched_at";

function outageInsertStatement(
  db: D1Database,
  row: NormalizedOutage,
  upsert: boolean,
) {
  const conflictClause = upsert
    ? " ON CONFLICT(city_key, outage_key) DO UPDATE SET " +
      "address = excluded.address, " +
      "outage_type = excluded.outage_type, " +
      "from_time = excluded.from_time, " +
      "to_time = excluded.to_time, " +
      "outage_date = excluded.outage_date, " +
      "outage_numbers = excluded.outage_numbers, " +
      "source_city_ids = excluded.source_city_ids, " +
      "fetched_at = excluded.fetched_at"
    : "";

  return db
    .prepare(
      "INSERT INTO outages " +
        "(city_key, outage_key, address, outage_type, from_time, to_time, " +
        "outage_date, outage_numbers, source_city_ids, fetched_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)" +
        conflictClause,
    )
    .bind(
      row.cityKey,
      row.outageKey,
      row.address,
      row.outageType,
      row.fromTime,
      row.toTime,
      row.outageDate,
      JSON.stringify(row.outageNumbers),
      JSON.stringify(row.sourceCityIds),
      row.fetchedAt,
    );
}

function statusUpsertStatement(
  db: D1Database,
  cityKey: string,
  fetchedAt: string,
  rowCount: number,
  activeDate: string,
  decision: string,
  snapshotDate: string,
) {
  return db
    .prepare(
      "INSERT INTO city_sync_status " +
        "(city_key, fetched_at, row_count, updated_at, active_date, " +
        "last_decision, last_snapshot_date) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(city_key) DO UPDATE SET " +
        "fetched_at = excluded.fetched_at, " +
        "row_count = excluded.row_count, " +
        "updated_at = excluded.updated_at, " +
        "active_date = excluded.active_date, " +
        "last_decision = excluded.last_decision, " +
        "last_snapshot_date = excluded.last_snapshot_date",
    )
    .bind(
      cityKey,
      fetchedAt,
      rowCount,
      new Date().toISOString(),
      activeDate,
      decision,
      snapshotDate,
    );
}

function cleanupStatements(db: D1Database) {
  return [
    db.prepare(
      "DELETE FROM processed_updates " +
        "WHERE processed_at < datetime('now', '-30 days')",
    ),
    db.prepare(
      "DELETE FROM notification_batches " +
        "WHERE julianday(created_at) < julianday('now', '-14 days')",
    ),
    db.prepare(
      "DELETE FROM notification_center_items " +
        "WHERE julianday(created_at) < julianday('now', '-14 days')",
    ),
    db.prepare(
      "DELETE FROM city_notification_deliveries " +
        "WHERE julianday(sent_at) < julianday('now', '-90 days')",
    ),
    db.prepare(
      "DELETE FROM city_notification_claims " +
        "WHERE julianday(claimed_at) < julianday('now', '-6 hours')",
    ),
    db.prepare(
      "DELETE FROM city_notification_events " +
        "WHERE julianday(created_at) < julianday('now', '-30 days')",
    ),
    db.prepare(
      "DELETE FROM personal_outage_notifications " +
        "WHERE julianday(sent_at) < julianday('now', '-90 days')",
    ),
  ];
}

export async function claimUpdate(
  db: D1Database,
  updateId: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      "INSERT OR IGNORE INTO processed_updates (update_id, processed_at) VALUES (?, ?)",
    )
    .bind(updateId, new Date().toISOString())
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function releaseUpdate(
  db: D1Database,
  updateId: number,
): Promise<void> {
  await db
    .prepare("DELETE FROM processed_updates WHERE update_id = ?")
    .bind(updateId)
    .run();
}

export async function getChatSession(
  db: D1Database,
  chatId: string,
): Promise<ChatSession | null> {
  return db
    .prepare(
      "SELECT chat_id, selected_city, awaiting_search, updated_at " +
        "FROM chat_sessions WHERE chat_id = ?",
    )
    .bind(chatId)
    .first<ChatSession>();
}

export async function setChatSession(
  db: D1Database,
  chatId: string,
  selectedCity: string | null,
  awaitingSearch: boolean,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO chat_sessions " +
        "(chat_id, selected_city, awaiting_search, updated_at) " +
        "VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(chat_id) DO UPDATE SET " +
        "selected_city = excluded.selected_city, " +
        "awaiting_search = excluded.awaiting_search, " +
        "updated_at = excluded.updated_at",
    )
    .bind(
      chatId,
      selectedCity,
      awaitingSearch ? 1 : 0,
      new Date().toISOString(),
    )
    .run();
}

export async function listCityOutages(
  db: D1Database,
  cityKey: string,
): Promise<OutageRow[]> {
  const result = await db
    .prepare(
      `SELECT ${OUTAGE_COLUMNS} FROM outages ` +
        "WHERE city_key = ? " +
        "ORDER BY outage_date, from_time, address LIMIT 500",
    )
    .bind(cityKey)
    .all<OutageRow>();
  return result.results;
}

export async function listCityOutagesForIdentity(
  db: D1Database,
  cityKey: string,
): Promise<OutageRow[]> {
  const result = await db
    .prepare(`SELECT ${OUTAGE_COLUMNS} FROM outages WHERE city_key = ?`)
    .bind(cityKey)
    .all<OutageRow>();
  return result.results;
}

export async function searchCityOutages(
  db: D1Database,
  cityKey: string,
  query: string,
): Promise<OutageRow[]> {
  const normalizedQuery = normalizePersianText(query);
  if (!normalizedQuery) {
    return [];
  }

  // Strict normalized substring matching only. No stop-word removal, fuzzy
  // similarity, token scoring, or result re-ranking is applied. Filtering in
  // the Worker also avoids D1 LIKE-pattern byte limits for Persian text.
  const rows = await listCityOutages(db, cityKey);
  return rows
    .filter((row) =>
      normalizePersianText(row.address).includes(normalizedQuery),
    )
    .slice(0, 150);
}

export async function getCitySyncStatus(
  db: D1Database,
  cityKey: string,
): Promise<CitySyncStatus | null> {
  return db
    .prepare(
      "SELECT city_key, fetched_at, row_count, updated_at, active_date, " +
        "last_decision, last_snapshot_date " +
        "FROM city_sync_status WHERE city_key = ?",
    )
    .bind(cityKey)
    .first<CitySyncStatus>();
}

export async function getPendingCitySnapshot(
  db: D1Database,
  cityKey: string,
): Promise<PendingCitySnapshot | null> {
  return db
    .prepare(
      "SELECT city_key, snapshot_date, fingerprint, rows_json, row_count, " +
        "consecutive_count, first_seen_at, last_seen_at, fetched_at " +
        "FROM pending_city_snapshots WHERE city_key = ?",
    )
    .bind(cityKey)
    .first<PendingCitySnapshot>();
}

export async function savePendingCitySnapshot(
  db: D1Database,
  cityKey: string,
  snapshotDate: string,
  fingerprint: string,
  rows: NormalizedOutage[],
  consecutiveCount: number,
  firstSeenAt: string,
  fetchedAt: string,
  activeDate: string,
  activeRowCount: number,
  decision: string,
): Promise<void> {
  const now = new Date().toISOString();
  await db.batch([
    db
      .prepare(
        "INSERT INTO pending_city_snapshots " +
          "(city_key, snapshot_date, fingerprint, rows_json, row_count, " +
          "consecutive_count, first_seen_at, last_seen_at, fetched_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(city_key) DO UPDATE SET " +
          "snapshot_date = excluded.snapshot_date, " +
          "fingerprint = excluded.fingerprint, " +
          "rows_json = excluded.rows_json, " +
          "row_count = excluded.row_count, " +
          "consecutive_count = excluded.consecutive_count, " +
          "first_seen_at = excluded.first_seen_at, " +
          "last_seen_at = excluded.last_seen_at, " +
          "fetched_at = excluded.fetched_at",
      )
      .bind(
        cityKey,
        snapshotDate,
        fingerprint,
        JSON.stringify(rows),
        rows.length,
        consecutiveCount,
        firstSeenAt,
        now,
        fetchedAt,
      ),
    statusUpsertStatement(
      db,
      cityKey,
      fetchedAt,
      activeRowCount,
      activeDate,
      decision,
      snapshotDate,
    ),
    ...cleanupStatements(db),
  ]);
}

export async function clearPendingCitySnapshot(
  db: D1Database,
  cityKey: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM pending_city_snapshots WHERE city_key = ?")
    .bind(cityKey)
    .run();
}

export async function updateCitySyncMetadata(
  db: D1Database,
  cityKey: string,
  fetchedAt: string,
  rowCount: number,
  activeDate: string,
  decision: string,
  snapshotDate: string,
): Promise<void> {
  await db.batch([
    statusUpsertStatement(
      db,
      cityKey,
      fetchedAt,
      rowCount,
      activeDate,
      decision,
      snapshotDate,
    ),
    ...cleanupStatements(db),
  ]);
}

export async function mergeCitySnapshot(
  db: D1Database,
  cityKey: string,
  rows: NormalizedOutage[],
  fetchedAt: string,
  activeDate: string,
  totalRowCount: number,
  decision: string,
): Promise<void> {
  await db.batch([
    ...rows.map((row) => outageInsertStatement(db, row, true)),
    statusUpsertStatement(
      db,
      cityKey,
      fetchedAt,
      totalRowCount,
      activeDate,
      decision,
      activeDate,
    ),
    ...cleanupStatements(db),
  ]);
}

export async function activateCitySnapshot(
  db: D1Database,
  cityKey: string,
  rows: NormalizedOutage[],
  fetchedAt: string,
  previousActiveDate: string,
  snapshotDate: string,
  decision: string,
): Promise<void> {
  const archivedAt = new Date().toISOString();
  const archiveDate = previousActiveDate || "unknown";

  await db.batch([
    db
      .prepare(
        "INSERT OR IGNORE INTO outage_archive " +
          "(city_key, snapshot_date, outage_key, address, outage_type, " +
          "from_time, to_time, outage_date, outage_numbers, source_city_ids, " +
          "fetched_at, archived_at) " +
          `SELECT city_key, ?, outage_key, address, outage_type, from_time, ` +
          "to_time, outage_date, outage_numbers, source_city_ids, fetched_at, ? " +
          "FROM outages WHERE city_key = ?",
      )
      .bind(archiveDate, archivedAt, cityKey),
    db.prepare("DELETE FROM outages WHERE city_key = ?").bind(cityKey),
    ...rows.map((row) => outageInsertStatement(db, row, false)),
    statusUpsertStatement(
      db,
      cityKey,
      fetchedAt,
      rows.length,
      snapshotDate,
      decision,
      snapshotDate,
    ),
    db
      .prepare("DELETE FROM pending_city_snapshots WHERE city_key = ?")
      .bind(cityKey),
    ...cleanupStatements(db),
  ]);
}

export async function recordOutageNumberObservations(
  db: D1Database,
  observations: NormalizedOutageObservation[],
): Promise<void> {
  if (observations.length === 0) {
    return;
  }

  await db.batch(
    observations.map((row) =>
      db
        .prepare(
          "INSERT INTO outage_number_observations " +
            "(city_key, outage_date, normalized_address, original_address, " +
            "outage_number, source_city_id, outage_time, outage_type, " +
            "registration_date, registerer, first_seen_at, last_seen_at, seen_count) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1) " +
            "ON CONFLICT(city_key, outage_date, normalized_address, " +
            "outage_number, source_city_id, outage_time) DO UPDATE SET " +
            "original_address = excluded.original_address, " +
            "outage_type = excluded.outage_type, " +
            "registration_date = excluded.registration_date, " +
            "registerer = excluded.registerer, " +
            "last_seen_at = excluded.last_seen_at, " +
            "seen_count = outage_number_observations.seen_count + 1",
        )
        .bind(
          row.cityKey,
          row.outageDate,
          row.normalizedAddress,
          row.originalAddress,
          row.outageNumber,
          row.sourceCityId,
          row.outageTime,
          row.outageType,
          row.registrationDate,
          row.registerer,
          row.fetchedAt,
          row.fetchedAt,
        ),
    ),
  );
}

export async function getOutageNumberAnalysis(
  db: D1Database,
  cityKey: string,
  limit: number,
): Promise<Record<string, unknown>> {
  const addressResult = await db
    .prepare(
      "SELECT city_key, outage_date, normalized_address, " +
        "MAX(original_address) AS address, " +
        "COUNT(DISTINCT outage_number) AS distinct_number_count, " +
        "GROUP_CONCAT(DISTINCT outage_number) AS outage_numbers, " +
        "MIN(first_seen_at) AS first_seen_at, " +
        "MAX(last_seen_at) AS last_seen_at, " +
        "SUM(seen_count) AS total_fetch_sightings " +
        "FROM outage_number_observations " +
        "WHERE (? = '' OR city_key = ?) " +
        "GROUP BY city_key, outage_date, normalized_address " +
        "ORDER BY outage_date DESC, distinct_number_count DESC, normalized_address " +
        "LIMIT ?",
    )
    .bind(cityKey, cityKey, limit)
    .all<Record<string, unknown>>();

  const numberResult = await db
    .prepare(
      "SELECT outage_number, " +
        "COUNT(DISTINCT city_key || char(31) || normalized_address) AS distinct_address_count, " +
        "COUNT(DISTINCT outage_date) AS distinct_date_count, " +
        "GROUP_CONCAT(DISTINCT city_key) AS cities, " +
        "MIN(first_seen_at) AS first_seen_at, " +
        "MAX(last_seen_at) AS last_seen_at, " +
        "SUM(seen_count) AS total_fetch_sightings " +
        "FROM outage_number_observations " +
        "WHERE (? = '' OR city_key = ?) " +
        "GROUP BY outage_number " +
        "HAVING distinct_address_count > 1 OR distinct_date_count > 1 " +
        "ORDER BY distinct_date_count DESC, distinct_address_count DESC, outage_number " +
        "LIMIT ?",
    )
    .bind(cityKey, cityKey, limit)
    .all<Record<string, unknown>>();

  return {
    city_key: cityKey || null,
    address_number_history: addressResult.results,
    reused_numbers: numberResult.results,
  };
}

export async function createNotificationBatch(
  db: D1Database,
  chatId: string,
  cityKey: string,
  rows: OutageRow[],
): Promise<string> {
  const id = crypto.randomUUID().replaceAll("-", "");
  const createdAt = new Date().toISOString();

  await db.batch([
    db
      .prepare(
        "INSERT INTO notification_batches " +
          "(id, chat_id, city_key, rows_json, created_at) VALUES (?, ?, ?, ?, ?)",
      )
      .bind(id, chatId, cityKey, JSON.stringify(rows), createdAt),
    db.prepare(
      "DELETE FROM notification_batches " +
        "WHERE julianday(created_at) < julianday('now', '-14 days')",
    ),
  ]);

  return id;
}

export async function getNotificationBatch(
  db: D1Database,
  id: string,
): Promise<NotificationBatch | null> {
  const record = await db
    .prepare(
      "SELECT id, chat_id, city_key, rows_json, created_at " +
        "FROM notification_batches WHERE id = ?",
    )
    .bind(id)
    .first<NotificationBatchRecord>();

  if (!record) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(record.rows_json);
  } catch {
    return null;
  }

  if (!Array.isArray(parsed)) {
    return null;
  }

  return {
    id: record.id,
    chatId: record.chat_id,
    cityKey: record.city_key,
    rows: parsed as OutageRow[],
    createdAt: record.created_at,
  };
}

function parseOutageRowsJson(value: string): OutageRow[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) {
    return null;
  }
  return parsed as OutageRow[];
}

function parseNotificationCenterPayload(
  value: string,
): NotificationCenterPayload | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") {
    return null;
  }
  const cities = (parsed as { cities?: unknown }).cities;
  if (!Array.isArray(cities)) {
    return null;
  }
  return parsed as NotificationCenterPayload;
}

export async function listCityNotificationSubscriptions(
  db: D1Database,
  telegramUserId: string,
): Promise<CityNotificationSubscription[]> {
  const result = await db
    .prepare(
      "SELECT telegram_user_id, chat_id, city_key, created_at, updated_at " +
        "FROM user_city_subscriptions WHERE telegram_user_id = ? " +
        "ORDER BY created_at, city_key",
    )
    .bind(telegramUserId)
    .all<CityNotificationSubscription>();
  return result.results;
}

export async function setCityNotificationSubscription(
  db: D1Database,
  telegramUserId: string,
  chatId: string,
  cityKey: string,
  enabled: boolean,
): Promise<void> {
  if (enabled) {
    const now = new Date().toISOString();
    await db
      .prepare(
        "INSERT INTO user_city_subscriptions " +
          "(telegram_user_id, chat_id, city_key, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(telegram_user_id, city_key) DO UPDATE SET " +
          "chat_id = excluded.chat_id, updated_at = excluded.updated_at",
      )
      .bind(telegramUserId, chatId, cityKey, now, now)
      .run();
    return;
  }

  await db
    .prepare(
      "DELETE FROM user_city_subscriptions " +
        "WHERE telegram_user_id = ? AND city_key = ?",
    )
    .bind(telegramUserId, cityKey)
    .run();
}

export async function queueCityNotificationEvent(
  db: D1Database,
  eventKey: string,
  cityKey: string,
  snapshotDate: string,
  changeType: string,
  rows: OutageRow[],
): Promise<boolean> {
  if (rows.length === 0) {
    return false;
  }
  const result = await db
    .prepare(
      "INSERT OR IGNORE INTO city_notification_events " +
        "(event_key, city_key, snapshot_date, change_type, rows_json, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?)",
    )
    .bind(
      eventKey,
      cityKey,
      snapshotDate,
      changeType,
      JSON.stringify(rows),
      new Date().toISOString(),
    )
    .run();
  return (result.meta.changes ?? 0) > 0;
}

export async function listPendingCityNotificationEvents(
  db: D1Database,
  limit = 1000,
): Promise<PendingCityNotificationEvent[]> {
  const result = await db
    .prepare(
      "SELECT s.telegram_user_id, s.chat_id, e.event_key, e.city_key, " +
        "e.snapshot_date, e.change_type, e.rows_json, e.created_at " +
        "FROM user_city_subscriptions s " +
        "JOIN city_notification_events e ON e.city_key = s.city_key " +
        "LEFT JOIN city_notification_deliveries d " +
        "ON d.telegram_user_id = s.telegram_user_id " +
        "AND d.event_key = e.event_key " +
        "LEFT JOIN feature_controls nc " +
        "ON nc.feature_key = 'notifications' " +
        "LEFT JOIN user_feature_overrides no " +
        "ON no.telegram_user_id = s.telegram_user_id " +
        "AND no.feature_key = 'notifications' " +
        "WHERE d.event_key IS NULL " +
        "AND CASE COALESCE(no.override_mode, 'inherit') " +
        "WHEN 'enabled' THEN 1 WHEN 'disabled' THEN 0 " +
        "ELSE COALESCE(nc.global_enabled, 1) END = 1 " +
        "AND julianday(e.created_at) >= julianday(s.created_at) " +
        "AND e.created_at >= CASE COALESCE(no.override_mode, 'inherit') " +
        "WHEN 'enabled' THEN COALESCE(no.updated_at, s.created_at) " +
        "ELSE MAX(COALESCE(no.updated_at, s.created_at), " +
        "COALESCE(nc.updated_at, s.created_at)) END " +
        "AND julianday(e.created_at) >= julianday('now', '-14 days') " +
        "ORDER BY s.telegram_user_id, e.created_at, e.event_key LIMIT ?",
    )
    .bind(Math.max(1, Math.min(5000, limit)))
    .all<PendingCityNotificationEventRecord>();

  const parsed: PendingCityNotificationEvent[] = [];
  for (const row of result.results) {
    const rows = parseOutageRowsJson(row.rows_json);
    if (!rows || rows.length === 0) {
      continue;
    }
    parsed.push({
      telegram_user_id: row.telegram_user_id,
      chat_id: row.chat_id,
      event_key: row.event_key,
      city_key: row.city_key,
      snapshot_date: row.snapshot_date,
      change_type: row.change_type,
      rows,
      created_at: row.created_at,
    });
  }
  return parsed;
}

export async function claimCityNotificationEvents(
  db: D1Database,
  telegramUserId: string,
  eventKeys: string[],
  claimToken: string,
): Promise<Set<string>> {
  const uniqueEventKeys = [...new Set(eventKeys)];
  if (uniqueEventKeys.length === 0) {
    return new Set();
  }

  const claimedAt = new Date().toISOString();
  const results = await db.batch(
    uniqueEventKeys.map((eventKey) =>
      db
        .prepare(
          "INSERT INTO city_notification_claims " +
            "(telegram_user_id, event_key, claim_token, claimed_at) " +
            "VALUES (?, ?, ?, ?) " +
            "ON CONFLICT(telegram_user_id, event_key) DO UPDATE SET " +
            "claim_token = excluded.claim_token, " +
            "claimed_at = excluded.claimed_at " +
            "WHERE julianday(city_notification_claims.claimed_at) " +
            "< julianday('now', '-4 hours')",
        )
        .bind(telegramUserId, eventKey, claimToken, claimedAt),
    ),
  );

  const claimed = new Set<string>();
  results.forEach((result, index) => {
    if ((result.meta.changes ?? 0) > 0) {
      const eventKey = uniqueEventKeys[index];
      if (eventKey) {
        claimed.add(eventKey);
      }
    }
  });
  return claimed;
}

export async function releaseCityNotificationClaims(
  db: D1Database,
  telegramUserId: string,
  claimToken: string,
): Promise<void> {
  await db
    .prepare(
      "DELETE FROM city_notification_claims " +
        "WHERE telegram_user_id = ? AND claim_token = ?",
    )
    .bind(telegramUserId, claimToken)
    .run();
}

export async function recordCityNotificationDelivery(
  db: D1Database,
  telegramUserId: string,
  chatId: string,
  payload: NotificationCenterPayload,
  eventKeys: string[],
): Promise<string> {
  const notificationId = crypto.randomUUID().replaceAll("-", "");
  const createdAt = new Date().toISOString();
  const uniqueEventKeys = [...new Set(eventKeys)];

  await db.batch([
    db
      .prepare(
        "INSERT INTO notification_center_items " +
          "(id, telegram_user_id, chat_id, payload_json, created_at, read_at) " +
          "VALUES (?, ?, ?, ?, ?, NULL)",
      )
      .bind(
        notificationId,
        telegramUserId,
        chatId,
        JSON.stringify(payload),
        createdAt,
      ),
    ...uniqueEventKeys.map((eventKey) =>
      db
        .prepare(
          "INSERT OR IGNORE INTO city_notification_deliveries " +
            "(telegram_user_id, event_key, notification_id, sent_at) " +
            "VALUES (?, ?, ?, ?)",
        )
        .bind(telegramUserId, eventKey, notificationId, createdAt),
    ),
  ]);

  return notificationId;
}

function notificationCenterItemFromRecord(
  record: NotificationCenterItemRecord,
): NotificationCenterItem | null {
  const payload = parseNotificationCenterPayload(record.payload_json);
  if (!payload) {
    return null;
  }
  return {
    id: record.id,
    telegram_user_id: record.telegram_user_id,
    chat_id: record.chat_id,
    payload,
    created_at: record.created_at,
    read_at: record.read_at,
  };
}

export async function listNotificationCenterItems(
  db: D1Database,
  telegramUserId: string,
  limit = 10,
): Promise<NotificationCenterItem[]> {
  const result = await db
    .prepare(
      "SELECT id, telegram_user_id, chat_id, payload_json, created_at, read_at " +
        "FROM notification_center_items WHERE telegram_user_id = ? " +
        "AND julianday(created_at) >= julianday('now', '-14 days') " +
        "ORDER BY created_at DESC LIMIT ?",
    )
    .bind(telegramUserId, Math.max(1, Math.min(20, limit)))
    .all<NotificationCenterItemRecord>();

  return result.results
    .map(notificationCenterItemFromRecord)
    .filter((item): item is NotificationCenterItem => item !== null);
}

export async function getNotificationCenterItem(
  db: D1Database,
  telegramUserId: string,
  notificationId: string,
): Promise<NotificationCenterItem | null> {
  const record = await db
    .prepare(
      "SELECT id, telegram_user_id, chat_id, payload_json, created_at, read_at " +
        "FROM notification_center_items " +
        "WHERE telegram_user_id = ? AND id = ?",
    )
    .bind(telegramUserId, notificationId)
    .first<NotificationCenterItemRecord>();
  return record ? notificationCenterItemFromRecord(record) : null;
}

export async function markNotificationCenterItemRead(
  db: D1Database,
  telegramUserId: string,
  notificationId: string,
): Promise<void> {
  await db
    .prepare(
      "UPDATE notification_center_items SET read_at = COALESCE(read_at, ?) " +
        "WHERE telegram_user_id = ? AND id = ?",
    )
    .bind(new Date().toISOString(), telegramUserId, notificationId)
    .run();
}

export async function listSyncStatuses(
  db: D1Database,
): Promise<CitySyncStatus[]> {
  const result = await db
    .prepare(
      "SELECT s.city_key, s.fetched_at, s.row_count, s.updated_at, " +
        "s.active_date, s.last_decision, s.last_snapshot_date, " +
        "p.snapshot_date AS pending_date, " +
        "p.row_count AS pending_row_count, " +
        "p.consecutive_count AS pending_consecutive_count " +
        "FROM city_sync_status s " +
        "LEFT JOIN pending_city_snapshots p ON p.city_key = s.city_key " +
        "ORDER BY s.city_key",
    )
    .all<CitySyncStatus>();
  return result.results;
}


export async function upsertTelegramUser(
  db: D1Database,
  telegramUser: TelegramUser,
  chatId: string,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      "INSERT INTO telegram_users " +
        "(telegram_user_id, chat_id, username, first_name, last_name, " +
        "is_authorized, last_seen_at) VALUES (?, ?, ?, ?, ?, 0, ?) " +
        "ON CONFLICT(telegram_user_id) DO UPDATE SET " +
        "chat_id = excluded.chat_id, " +
        "username = excluded.username, " +
        "first_name = excluded.first_name, " +
        "last_name = excluded.last_name, " +
        "last_seen_at = excluded.last_seen_at",
    )
    .bind(
      String(telegramUser.id),
      chatId,
      telegramUser.username?.trim() ?? "",
      telegramUser.first_name?.trim() ?? "",
      telegramUser.last_name?.trim() ?? "",
      now,
    )
    .run();
}

export async function getTelegramUser(
  db: D1Database,
  telegramUserId: string,
): Promise<TelegramUserRecord | null> {
  return db
    .prepare(
      "SELECT telegram_user_id, chat_id, username, first_name, last_name, " +
        "is_authorized, authorized_at, revoked_at, last_seen_at, " +
        "failed_password_attempts, password_window_started_at, locked_until " +
        "FROM telegram_users WHERE telegram_user_id = ?",
    )
    .bind(telegramUserId)
    .first<TelegramUserRecord>();
}

export async function authorizeTelegramUser(
  db: D1Database,
  telegramUserId: string,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .prepare(
      "UPDATE telegram_users SET is_authorized = 1, authorized_at = ?, " +
        "revoked_at = NULL, failed_password_attempts = 0, " +
        "password_window_started_at = NULL, locked_until = NULL " +
        "WHERE telegram_user_id = ?",
    )
    .bind(now, telegramUserId)
    .run();
}

export async function revokeTelegramUser(
  db: D1Database,
  telegramUserId: string,
): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await db
    .prepare(
      "UPDATE telegram_users SET is_authorized = 0, revoked_at = ?, " +
        "failed_password_attempts = 0, password_window_started_at = NULL, " +
        "locked_until = NULL WHERE telegram_user_id = ?",
    )
    .bind(now, telegramUserId)
    .run();
  await db.batch([
    db.prepare(
      "DELETE FROM service_password_grants " +
        "WHERE telegram_user_id = ? AND service_key = 'personal_outage'",
    ).bind(telegramUserId),
    db.prepare(
      "DELETE FROM service_password_attempts " +
        "WHERE telegram_user_id = ? AND service_key = 'personal_outage'",
    ).bind(telegramUserId),
    db.prepare(
      "DELETE FROM service_password_flows WHERE telegram_user_id = ?",
    ).bind(telegramUserId),
  ]);
  await clearPersonalizationFlow(db, telegramUserId);
  return (result.meta.changes ?? 0) > 0;
}

export async function recordPasswordFailure(
  db: D1Database,
  telegramUserId: string,
): Promise<PasswordFailureState> {
  const user = await getTelegramUser(db, telegramUserId);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const windowMs = 15 * 60 * 1000;
  const existingStartMs = user?.password_window_started_at
    ? Date.parse(user.password_window_started_at)
    : Number.NaN;

  const windowExpired =
    !Number.isFinite(existingStartMs) || nowMs - existingStartMs >= windowMs;
  const attempts = windowExpired
    ? 1
    : Math.max(0, user?.failed_password_attempts ?? 0) + 1;
  const windowStartedAt = windowExpired
    ? now
    : (user?.password_window_started_at ?? now);
  const lockedUntil =
    attempts >= 5 ? new Date(nowMs + windowMs).toISOString() : null;

  await db
    .prepare(
      "UPDATE telegram_users SET failed_password_attempts = ?, " +
        "password_window_started_at = ?, locked_until = ? " +
        "WHERE telegram_user_id = ?",
    )
    .bind(attempts, windowStartedAt, lockedUntil, telegramUserId)
    .run();

  return { attempts, lockedUntil };
}

export async function getPersonalizationFlow(
  db: D1Database,
  telegramUserId: string,
): Promise<PersonalizationFlow | null> {
  return db
    .prepare(
      "SELECT telegram_user_id, chat_id, state, city_key, match_mode, " +
        "profile_id, profile_label, match_value, updated_at " +
        "FROM personalization_flows WHERE telegram_user_id = ?",
    )
    .bind(telegramUserId)
    .first<PersonalizationFlow>();
}

export async function setPersonalizationFlow(
  db: D1Database,
  telegramUserId: string,
  chatId: string,
  state: string,
  cityKey: string | null,
  matchMode: PersonalMatchMode | null,
  profileId: string | null = null,
  profileLabel: string | null = null,
  matchValue: string | null = null,
): Promise<void> {
  await db
    .prepare(
      "INSERT INTO personalization_flows " +
        "(telegram_user_id, chat_id, state, city_key, match_mode, profile_id, " +
        "profile_label, match_value, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(telegram_user_id) DO UPDATE SET " +
        "chat_id = excluded.chat_id, state = excluded.state, " +
        "city_key = excluded.city_key, match_mode = excluded.match_mode, " +
        "profile_id = excluded.profile_id, profile_label = excluded.profile_label, " +
        "match_value = excluded.match_value, updated_at = excluded.updated_at",
    )
    .bind(
      telegramUserId,
      chatId,
      state,
      cityKey,
      matchMode,
      profileId,
      profileLabel,
      matchValue,
      new Date().toISOString(),
    )
    .run();
}

export async function clearPersonalizationFlow(
  db: D1Database,
  telegramUserId: string,
): Promise<void> {
  await db
    .prepare("DELETE FROM personalization_flows WHERE telegram_user_id = ?")
    .bind(telegramUserId)
    .run();
}

const PERSONAL_PROFILE_COLUMNS =
  "profile_id, telegram_user_id, profile_label, city_key, match_mode, " +
  "match_value, reminder_minutes, created_at, updated_at";

export async function listPersonalOutageProfiles(
  db: D1Database,
  telegramUserId: string,
): Promise<PersonalOutageProfile[]> {
  const result = await db
    .prepare(
      `SELECT ${PERSONAL_PROFILE_COLUMNS} FROM personal_outage_profiles ` +
        "WHERE telegram_user_id = ? ORDER BY created_at, profile_id LIMIT 3",
    )
    .bind(telegramUserId)
    .all<PersonalOutageProfile>();
  return result.results;
}

export async function getPersonalOutageProfile(
  db: D1Database,
  telegramUserId: string,
  profileId: string,
): Promise<PersonalOutageProfile | null> {
  return db
    .prepare(
      `SELECT ${PERSONAL_PROFILE_COLUMNS} FROM personal_outage_profiles ` +
        "WHERE telegram_user_id = ? AND profile_id = ?",
    )
    .bind(telegramUserId, profileId)
    .first<PersonalOutageProfile>();
}

export async function savePersonalOutageProfile(
  db: D1Database,
  telegramUserId: string,
  profileId: string | null,
  profileLabel: string,
  cityKey: string,
  matchMode: PersonalMatchMode,
  matchValue: string,
  reminderMinutes: number,
): Promise<PersonalOutageProfile> {
  if (![0, 30, 60].includes(reminderMinutes)) {
    throw new Error("Invalid reminder minutes.");
  }
  const now = new Date().toISOString();
  const duplicate = await db
    .prepare(
      "SELECT profile_id FROM personal_outage_profiles " +
        "WHERE telegram_user_id = ? AND city_key = ? AND match_mode = ? " +
        "AND match_value = ? AND (? IS NULL OR profile_id <> ?) LIMIT 1",
    )
    .bind(
      telegramUserId,
      cityKey,
      matchMode,
      matchValue,
      profileId,
      profileId,
    )
    .first<{ profile_id: string }>();
  if (duplicate) {
    throw new Error("Duplicate personal outage profile.");
  }

  if (profileId) {
    const result = await db
      .prepare(
        "UPDATE personal_outage_profiles SET profile_label = ?, city_key = ?, " +
          "match_mode = ?, match_value = ?, reminder_minutes = ?, updated_at = ? " +
          "WHERE telegram_user_id = ? AND profile_id = ?",
      )
      .bind(
        profileLabel,
        cityKey,
        matchMode,
        matchValue,
        reminderMinutes,
        now,
        telegramUserId,
        profileId,
      )
      .run();
    if ((result.meta.changes ?? 0) === 0) {
      throw new Error("Personal outage profile was not found for editing.");
    }
  } else {
    const count = await db
      .prepare(
        "SELECT COUNT(*) AS total FROM personal_outage_profiles " +
          "WHERE telegram_user_id = ?",
      )
      .bind(telegramUserId)
      .first<{ total: number }>();
    if ((count?.total ?? 0) >= 3) {
      throw new Error("A user can save at most three personal outage profiles.");
    }

    profileId = crypto.randomUUID().replaceAll("-", "");
    await db
      .prepare(
        "INSERT INTO personal_outage_profiles " +
          "(profile_id, telegram_user_id, profile_label, city_key, match_mode, " +
          "match_value, reminder_minutes, created_at, updated_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        profileId,
        telegramUserId,
        profileLabel,
        cityKey,
        matchMode,
        matchValue,
        reminderMinutes,
        now,
        now,
      )
      .run();
  }

  const saved = await getPersonalOutageProfile(db, telegramUserId, profileId);
  if (!saved) {
    throw new Error("Personal outage profile was not saved.");
  }
  return saved;
}

export async function deletePersonalOutageProfile(
  db: D1Database,
  telegramUserId: string,
  profileId: string,
): Promise<boolean> {
  const result = await db
    .prepare(
      "DELETE FROM personal_outage_profiles " +
        "WHERE telegram_user_id = ? AND profile_id = ?",
    )
    .bind(telegramUserId, profileId)
    .run();
  return (result.meta.changes ?? 0) > 0;
}


function effectiveFeatureEnabled(
  globalEnabled: number,
  overrideMode: FeatureOverrideMode,
): boolean {
  if (overrideMode === "enabled") {
    return true;
  }
  if (overrideMode === "disabled") {
    return false;
  }
  return globalEnabled === 1;
}

export async function getFeatureControlStatus(
  db: D1Database,
  featureKey: FeatureKey,
): Promise<FeatureControlStatus> {
  const record = await db
    .prepare(
      "SELECT feature_key, global_enabled, updated_by, updated_at " +
        "FROM feature_controls WHERE feature_key = ?",
    )
    .bind(featureKey)
    .first<FeatureControlStatus>();

  return record ?? {
    feature_key: featureKey,
    global_enabled: 1,
    updated_by: "",
    updated_at: "",
  };
}

export async function listFeatureControlStatuses(
  db: D1Database,
): Promise<FeatureControlStatus[]> {
  const result = await db
    .prepare(
      "SELECT feature_key, global_enabled, updated_by, updated_at " +
        "FROM feature_controls " +
        "WHERE feature_key IN ('notifications', 'personalization') " +
        "ORDER BY feature_key",
    )
    .all<FeatureControlStatus>();

  const byKey = new Map(
    result.results.map((row) => [row.feature_key, row] as const),
  );

  return (["notifications", "personalization"] as FeatureKey[]).map(
    (featureKey) =>
      byKey.get(featureKey) ?? {
        feature_key: featureKey,
        global_enabled: 1,
        updated_by: "",
        updated_at: "",
      },
  );
}

export async function getUserFeatureStatus(
  db: D1Database,
  telegramUserId: string,
  featureKey: FeatureKey,
): Promise<UserFeatureStatus> {
  const [control, override] = await Promise.all([
    getFeatureControlStatus(db, featureKey),
    db
      .prepare(
        "SELECT override_mode, updated_at FROM user_feature_overrides " +
          "WHERE telegram_user_id = ? AND feature_key = ?",
      )
      .bind(telegramUserId, featureKey)
      .first<{
        override_mode: FeatureOverrideMode;
        updated_at: string;
      }>(),
  ]);

  const overrideMode = override?.override_mode ?? "inherit";
  return {
    feature_key: featureKey,
    global_enabled: control.global_enabled,
    override_mode: overrideMode,
    effective_enabled: effectiveFeatureEnabled(
      control.global_enabled,
      overrideMode,
    ),
    global_updated_at: control.updated_at,
    override_updated_at: override?.updated_at ?? null,
  };
}

export async function getUserFeatureStatuses(
  db: D1Database,
  telegramUserId: string,
): Promise<UserFeatureStatus[]> {
  return Promise.all(
    (["notifications", "personalization"] as FeatureKey[]).map(
      (featureKey) => getUserFeatureStatus(db, telegramUserId, featureKey),
    ),
  );
}

export async function isFeatureEnabledForUser(
  db: D1Database,
  telegramUserId: string,
  featureKey: FeatureKey,
): Promise<boolean> {
  return (await getUserFeatureStatus(db, telegramUserId, featureKey))
    .effective_enabled;
}

export async function setGlobalFeatureEnabled(
  db: D1Database,
  featureKey: FeatureKey,
  enabled: boolean,
  adminTelegramUserId: string,
): Promise<boolean> {
  const current = await getFeatureControlStatus(db, featureKey);
  const nextValue = enabled ? 1 : 0;

  if (current.global_enabled === nextValue) {
    return false;
  }

  const now = new Date().toISOString();
  const auditId = crypto.randomUUID().replaceAll("-", "");

  await db.batch([
    db
      .prepare(
        "INSERT INTO feature_controls " +
          "(feature_key, global_enabled, updated_by, updated_at) " +
          "VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(feature_key) DO UPDATE SET " +
          "global_enabled = excluded.global_enabled, " +
          "updated_by = excluded.updated_by, " +
          "updated_at = excluded.updated_at",
      )
      .bind(featureKey, nextValue, adminTelegramUserId, now),
    db
      .prepare(
        "INSERT INTO admin_feature_control_audit " +
          "(id, admin_telegram_user_id, action_scope, " +
          "target_telegram_user_id, feature_key, previous_value, " +
          "new_value, created_at) VALUES (?, ?, 'global', NULL, ?, ?, ?, ?)",
      )
      .bind(
        auditId,
        adminTelegramUserId,
        featureKey,
        current.global_enabled === 1 ? "enabled" : "disabled",
        enabled ? "enabled" : "disabled",
        now,
      ),
  ]);

  return true;
}

export async function setUserFeatureOverride(
  db: D1Database,
  telegramUserId: string,
  featureKey: FeatureKey,
  overrideMode: FeatureOverrideMode,
  adminTelegramUserId: string,
): Promise<boolean> {
  const current = await getUserFeatureStatus(
    db,
    telegramUserId,
    featureKey,
  );

  if (current.override_mode === overrideMode) {
    return false;
  }

  const now = new Date().toISOString();
  const auditId = crypto.randomUUID().replaceAll("-", "");

  await db.batch([
    db
      .prepare(
        "INSERT INTO user_feature_overrides " +
          "(telegram_user_id, feature_key, override_mode, updated_by, updated_at) " +
          "VALUES (?, ?, ?, ?, ?) " +
          "ON CONFLICT(telegram_user_id, feature_key) DO UPDATE SET " +
          "override_mode = excluded.override_mode, " +
          "updated_by = excluded.updated_by, " +
          "updated_at = excluded.updated_at",
      )
      .bind(
        telegramUserId,
        featureKey,
        overrideMode,
        adminTelegramUserId,
        now,
      ),
    db
      .prepare(
        "INSERT INTO admin_feature_control_audit " +
          "(id, admin_telegram_user_id, action_scope, " +
          "target_telegram_user_id, feature_key, previous_value, " +
          "new_value, created_at) VALUES (?, ?, 'user', ?, ?, ?, ?, ?)",
      )
      .bind(
        auditId,
        adminTelegramUserId,
        telegramUserId,
        featureKey,
        current.override_mode,
        overrideMode,
        now,
      ),
  ]);

  return true;
}

export async function listFeatureControlAudit(
  db: D1Database,
  limit = 10,
): Promise<FeatureControlAuditRecord[]> {
  const result = await db
    .prepare(
      "SELECT id, admin_telegram_user_id, action_scope, " +
        "target_telegram_user_id, feature_key, previous_value, " +
        "new_value, created_at FROM admin_feature_control_audit " +
        "ORDER BY created_at DESC LIMIT ?",
    )
    .bind(Math.max(1, Math.min(50, limit)))
    .all<FeatureControlAuditRecord>();

  return result.results;
}

export async function listTelegramUsersWithFeatureStatuses(
  db: D1Database,
  limit = 50,
): Promise<AdminUserFeatureRecord[]> {
  const result = await db
    .prepare(
      "SELECT u.telegram_user_id, u.chat_id, u.username, u.first_name, " +
        "u.last_name, u.is_authorized, u.authorized_at, u.revoked_at, " +
        "u.last_seen_at, u.failed_password_attempts, " +
        "u.password_window_started_at, u.locked_until, " +
        "COALESCE(no.override_mode, 'inherit') AS notifications_override, " +
        "COALESCE(po.override_mode, 'inherit') AS personalization_override, " +
        "CASE COALESCE(no.override_mode, 'inherit') " +
        "WHEN 'enabled' THEN 1 WHEN 'disabled' THEN 0 " +
        "ELSE COALESCE(nc.global_enabled, 1) END AS notifications_effective, " +
        "CASE COALESCE(po.override_mode, 'inherit') " +
        "WHEN 'enabled' THEN 1 WHEN 'disabled' THEN 0 " +
        "ELSE COALESCE(pc.global_enabled, 1) END AS personalization_effective " +
        "FROM telegram_users u " +
        "LEFT JOIN feature_controls nc ON nc.feature_key = 'notifications' " +
        "LEFT JOIN feature_controls pc ON pc.feature_key = 'personalization' " +
        "LEFT JOIN user_feature_overrides no " +
        "ON no.telegram_user_id = u.telegram_user_id " +
        "AND no.feature_key = 'notifications' " +
        "LEFT JOIN user_feature_overrides po " +
        "ON po.telegram_user_id = u.telegram_user_id " +
        "AND po.feature_key = 'personalization' " +
        "ORDER BY u.last_seen_at DESC LIMIT ?",
    )
    .bind(Math.max(1, Math.min(200, limit)))
    .all<AdminUserFeatureRecord>();

  return result.results;
}

export async function listAuthorizedTelegramUsers(
  db: D1Database,
  limit = 50,
): Promise<TelegramUserRecord[]> {
  const result = await db
    .prepare(
      "SELECT telegram_user_id, chat_id, username, first_name, last_name, " +
        "is_authorized, authorized_at, revoked_at, last_seen_at, " +
        "failed_password_attempts, password_window_started_at, locked_until " +
        "FROM telegram_users WHERE is_authorized = 1 " +
        "ORDER BY last_seen_at DESC LIMIT ?",
    )
    .bind(limit)
    .all<TelegramUserRecord>();
  return result.results;
}

export async function listAuthorizedPersonalProfilesByCity(
  db: D1Database,
  cityKey: string,
): Promise<AuthorizedPersonalProfile[]> {
  const result = await db
    .prepare(
      "SELECT p.profile_id, p.telegram_user_id, p.profile_label, p.city_key, " +
        "p.match_mode, p.match_value, p.reminder_minutes, p.created_at, p.updated_at, " +
        "u.chat_id, u.username, u.first_name, u.last_name " +
        "FROM personal_outage_profiles p " +
        "JOIN telegram_users u ON u.telegram_user_id = p.telegram_user_id " +
        "LEFT JOIN feature_controls nc ON nc.feature_key = 'notifications' " +
        "LEFT JOIN feature_controls pc ON pc.feature_key = 'personalization' " +
        "LEFT JOIN user_feature_overrides no " +
        "ON no.telegram_user_id = p.telegram_user_id " +
        "AND no.feature_key = 'notifications' " +
        "LEFT JOIN user_feature_overrides po " +
        "ON po.telegram_user_id = p.telegram_user_id " +
        "AND po.feature_key = 'personalization' " +
        "LEFT JOIN service_password_settings ps " +
        "ON ps.service_key = 'personal_outage' " +
        "LEFT JOIN service_password_grants pg " +
        "ON pg.telegram_user_id = p.telegram_user_id " +
        "AND pg.service_key = 'personal_outage' " +
        "AND pg.password_version = COALESCE(ps.password_version, 1) " +
        "WHERE p.city_key = ? " +
        "AND (COALESCE(ps.is_enabled, 1) = 0 OR pg.telegram_user_id IS NOT NULL) " +
        "AND CASE COALESCE(no.override_mode, 'inherit') " +
        "WHEN 'enabled' THEN 1 WHEN 'disabled' THEN 0 " +
        "ELSE COALESCE(nc.global_enabled, 1) END = 1 " +
        "AND CASE COALESCE(po.override_mode, 'inherit') " +
        "WHEN 'enabled' THEN 1 WHEN 'disabled' THEN 0 " +
        "ELSE COALESCE(pc.global_enabled, 1) END = 1 " +
        "ORDER BY p.telegram_user_id, p.created_at",
    )
    .bind(cityKey)
    .all<AuthorizedPersonalProfile>();
  return result.results;
}

export async function listSentPersonalNotificationProfileIds(
  db: D1Database,
  cityKey: string,
  snapshotDate: string,
): Promise<Set<string>> {
  const result = await db
    .prepare(
      "SELECT profile_id FROM personal_outage_notifications " +
        "WHERE city_key = ? AND snapshot_date = ?",
    )
    .bind(cityKey, snapshotDate)
    .all<{ profile_id: string }>();
  return new Set(result.results.map((row) => row.profile_id));
}

export async function recordPersonalNotificationDeliveries(
  db: D1Database,
  snapshotDate: string,
  deliveries: Array<{
    profile: AuthorizedPersonalProfile;
    matchedOutageKeys: string[];
  }>,
): Promise<void> {
  if (deliveries.length === 0) {
    return;
  }
  const sentAt = new Date().toISOString();
  await db.batch(
    deliveries.map(({ profile, matchedOutageKeys }) =>
      db
        .prepare(
          "INSERT OR IGNORE INTO personal_outage_notifications " +
            "(profile_id, telegram_user_id, city_key, snapshot_date, " +
            "matched_outage_keys, sent_at) VALUES (?, ?, ?, ?, ?, ?)",
        )
        .bind(
          profile.profile_id,
          profile.telegram_user_id,
          profile.city_key,
          snapshotDate,
          JSON.stringify(matchedOutageKeys),
          sentAt,
        ),
    ),
  );
}


export async function listSentPersonalChangeEventKeys(
  db: D1Database,
  cityKey: string,
  snapshotDate: string,
): Promise<Set<string>> {
  const result = await db
    .prepare(
      "SELECT event_key FROM personal_outage_change_notifications " +
        "WHERE city_key = ? AND snapshot_date = ?",
    )
    .bind(cityKey, snapshotDate)
    .all<{ event_key: string }>();
  return new Set(result.results.map((row) => row.event_key));
}

export async function recordPersonalChangeDeliveries(
  db: D1Database,
  deliveries: Array<{
    eventKey: string;
    profile: AuthorizedPersonalProfile;
    snapshotDate: string;
    outageKey: string;
    changeType: string;
  }>,
): Promise<void> {
  if (deliveries.length === 0) {
    return;
  }
  const sentAt = new Date().toISOString();
  await db.batch(
    deliveries.map((delivery) =>
      db
        .prepare(
          "INSERT OR IGNORE INTO personal_outage_change_notifications " +
            "(event_key, profile_id, telegram_user_id, city_key, snapshot_date, " +
            "outage_key, change_type, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          delivery.eventKey,
          delivery.profile.profile_id,
          delivery.profile.telegram_user_id,
          delivery.profile.city_key,
          delivery.snapshotDate,
          delivery.outageKey,
          delivery.changeType,
          sentAt,
        ),
    ),
  );
}

export async function listAuthorizedPersonalProfilesWithReminders(
  db: D1Database,
): Promise<AuthorizedPersonalProfile[]> {
  const result = await db
    .prepare(
      "SELECT p.profile_id, p.telegram_user_id, p.profile_label, p.city_key, " +
        "p.match_mode, p.match_value, p.reminder_minutes, p.created_at, p.updated_at, " +
        "u.chat_id, u.username, u.first_name, u.last_name " +
        "FROM personal_outage_profiles p " +
        "JOIN telegram_users u ON u.telegram_user_id = p.telegram_user_id " +
        "LEFT JOIN feature_controls nc ON nc.feature_key = 'notifications' " +
        "LEFT JOIN feature_controls pc ON pc.feature_key = 'personalization' " +
        "LEFT JOIN user_feature_overrides no " +
        "ON no.telegram_user_id = p.telegram_user_id " +
        "AND no.feature_key = 'notifications' " +
        "LEFT JOIN user_feature_overrides po " +
        "ON po.telegram_user_id = p.telegram_user_id " +
        "AND po.feature_key = 'personalization' " +
        "LEFT JOIN service_password_settings ps " +
        "ON ps.service_key = 'personal_outage' " +
        "LEFT JOIN service_password_grants pg " +
        "ON pg.telegram_user_id = p.telegram_user_id " +
        "AND pg.service_key = 'personal_outage' " +
        "AND pg.password_version = COALESCE(ps.password_version, 1) " +
        "WHERE p.reminder_minutes > 0 " +
        "AND (COALESCE(ps.is_enabled, 1) = 0 OR pg.telegram_user_id IS NOT NULL) " +
        "AND CASE COALESCE(no.override_mode, 'inherit') " +
        "WHEN 'enabled' THEN 1 WHEN 'disabled' THEN 0 " +
        "ELSE COALESCE(nc.global_enabled, 1) END = 1 " +
        "AND CASE COALESCE(po.override_mode, 'inherit') " +
        "WHEN 'enabled' THEN 1 WHEN 'disabled' THEN 0 " +
        "ELSE COALESCE(pc.global_enabled, 1) END = 1 " +
        "ORDER BY p.telegram_user_id, p.created_at",
    )
    .all<AuthorizedPersonalProfile>();
  return result.results;
}

export async function listSentReminderKeys(
  db: D1Database,
  snapshotDates: string[],
): Promise<Set<string>> {
  if (snapshotDates.length === 0) {
    return new Set();
  }
  const placeholders = snapshotDates.map(() => "?").join(", ");
  const result = await db
    .prepare(
      "SELECT profile_id, snapshot_date, outage_key, reminder_minutes " +
        "FROM personal_outage_reminders WHERE snapshot_date IN (" +
        placeholders +
        ")",
    )
    .bind(...snapshotDates)
    .all<{
      profile_id: string;
      snapshot_date: string;
      outage_key: string;
      reminder_minutes: number;
    }>();
  return new Set(
    result.results.map(
      (row) =>
        `${row.profile_id}|${row.snapshot_date}|${row.outage_key}|${row.reminder_minutes}`,
    ),
  );
}

export async function recordReminderDeliveries(
  db: D1Database,
  deliveries: Array<{
    profile: AuthorizedPersonalProfile;
    snapshotDate: string;
    outageKey: string;
  }>,
): Promise<void> {
  if (deliveries.length === 0) {
    return;
  }
  const sentAt = new Date().toISOString();
  await db.batch(
    deliveries.map((delivery) =>
      db
        .prepare(
          "INSERT OR IGNORE INTO personal_outage_reminders " +
            "(profile_id, telegram_user_id, city_key, snapshot_date, outage_key, " +
            "reminder_minutes, sent_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(
          delivery.profile.profile_id,
          delivery.profile.telegram_user_id,
          delivery.profile.city_key,
          delivery.snapshotDate,
          delivery.outageKey,
          delivery.profile.reminder_minutes,
          sentAt,
        ),
    ),
  );
}

async function countTable(
  db: D1Database,
  sql: string,
): Promise<number> {
  const row = await db.prepare(sql).first<{ total: number }>();
  return Number(row?.total ?? 0);
}

export async function getAdminSystemStats(
  db: D1Database,
): Promise<AdminSystemStats> {
  const [
    authorizedUsers,
    personalProfiles,
    activeOutages,
    archivedOutages,
    observations,
    dailyNotifications,
    changeNotifications,
    reminders,
    pendingSpecialRequests,
    supportStarsTotal,
    pendingTetherSubmissions,
    manualOperations24h,
  ] = await Promise.all([
    countTable(db, "SELECT COUNT(*) AS total FROM telegram_users WHERE is_authorized = 1"),
    countTable(db, "SELECT COUNT(*) AS total FROM personal_outage_profiles"),
    countTable(db, "SELECT COUNT(*) AS total FROM outages"),
    countTable(db, "SELECT COUNT(*) AS total FROM outage_archive"),
    countTable(db, "SELECT COUNT(*) AS total FROM outage_number_observations"),
    countTable(
      db,
      "SELECT COUNT(*) AS total FROM personal_outage_notifications " +
        "WHERE julianday(sent_at) >= julianday('now', '-1 day')",
    ),
    countTable(
      db,
      "SELECT COUNT(*) AS total FROM personal_outage_change_notifications " +
        "WHERE julianday(sent_at) >= julianday('now', '-1 day')",
    ),
    countTable(
      db,
      "SELECT COUNT(*) AS total FROM personal_outage_reminders " +
        "WHERE julianday(sent_at) >= julianday('now', '-1 day')",
    ),
    countTable(db, "SELECT COUNT(*) AS total FROM special_lookup_requests WHERE status = 'pending'"),
    countTable(db, "SELECT COALESCE(SUM(amount), 0) AS total FROM support_payments WHERE currency = 'XTR' AND status = 'paid'"),
    countTable(db, "SELECT COUNT(*) AS total FROM support_tether_submissions WHERE status = 'pending'"),
    countTable(
      db,
      "SELECT COUNT(*) AS total FROM admin_operation_runs " +
        "WHERE julianday(created_at) >= julianday('now', '-1 day')",
    ),
  ]);
  return {
    authorized_users: authorizedUsers,
    personal_profiles: personalProfiles,
    active_outages: activeOutages,
    archived_outages: archivedOutages,
    outage_number_observations: observations,
    daily_notifications_24h: dailyNotifications,
    change_notifications_24h: changeNotifications,
    reminders_24h: reminders,
    pending_special_requests: pendingSpecialRequests,
    support_stars_total: supportStarsTotal,
    pending_tether_submissions: pendingTetherSubmissions,
    manual_operations_24h: manualOperations24h,
  };
}

export async function runDatabaseMaintenance(
  db: D1Database,
): Promise<{ deletedRows: number }> {
  const statements = [
    db.prepare(
      "DELETE FROM processed_updates WHERE processed_at < datetime('now', '-30 days')",
    ),
    db.prepare(
      "DELETE FROM notification_batches " +
        "WHERE julianday(created_at) < julianday('now', '-14 days')",
    ),
    db.prepare(
      "DELETE FROM notification_center_items " +
        "WHERE julianday(created_at) < julianday('now', '-14 days')",
    ),
    db.prepare(
      "DELETE FROM city_notification_deliveries " +
        "WHERE julianday(sent_at) < julianday('now', '-90 days')",
    ),
    db.prepare(
      "DELETE FROM city_notification_claims " +
        "WHERE julianday(claimed_at) < julianday('now', '-6 hours')",
    ),
    db.prepare(
      "DELETE FROM city_notification_events " +
        "WHERE julianday(created_at) < julianday('now', '-30 days')",
    ),
    db.prepare(
      "DELETE FROM personal_outage_notifications " +
        "WHERE julianday(sent_at) < julianday('now', '-90 days')",
    ),
    db.prepare(
      "DELETE FROM personal_outage_change_notifications " +
        "WHERE julianday(sent_at) < julianday('now', '-180 days')",
    ),
    db.prepare(
      "DELETE FROM personal_outage_reminders " +
        "WHERE julianday(sent_at) < julianday('now', '-180 days')",
    ),
    db.prepare(
      "DELETE FROM outage_archive " +
        "WHERE julianday(archived_at) < julianday('now', '-365 days')",
    ),
    db.prepare(
      "DELETE FROM outage_number_observations " +
        "WHERE julianday(last_seen_at) < julianday('now', '-730 days')",
    ),
    db.prepare(
      "DELETE FROM admin_operation_runs " +
        "WHERE julianday(created_at) < julianday('now', '-90 days')",
    ),
    db.prepare(
      "DELETE FROM city_discovery_bulk_batches " +
        "WHERE status <> 'pending' AND julianday(created_at) < julianday('now', '-180 days')",
    ),
    db.prepare(
      "DELETE FROM special_lookup_flows " +
        "WHERE julianday(updated_at) < julianday('now', '-1 day')",
    ),
    db.prepare(
      "DELETE FROM support_flows " +
        "WHERE julianday(updated_at) < julianday('now', '-1 day')",
    ),
    db.prepare(
      "DELETE FROM special_outage_reminders " +
        "WHERE julianday(sent_at) < julianday('now', '-180 days')",
    ),
    db.prepare(
      "DELETE FROM special_outage_change_events " +
        "WHERE julianday(sent_at) < julianday('now', '-365 days')",
    ),
    db.prepare(
      "DELETE FROM special_lookup_requests " +
        "WHERE status = 'rejected' AND julianday(updated_at) < julianday('now', '-90 days')",
    ),
    db.prepare(
      "DELETE FROM support_tether_submissions " +
        "WHERE status <> 'pending' AND julianday(created_at) < julianday('now', '-365 days')",
    ),
  ];
  const results = await db.batch(statements);
  return {
    deletedRows: results.reduce(
      (total, result) => total + Number(result.meta.changes ?? 0),
      0,
    ),
  };
}
