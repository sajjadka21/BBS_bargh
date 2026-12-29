import type { D1Database, Env } from "./types";

export interface SpecialLookupFlow {
  telegram_user_id: string;
  chat_id: string;
  state: string;
  province: string;
  county: string;
  request_label: string;
  bill_id_ciphertext: string;
  bill_id_hash: string;
  bill_id_last4: string;
  target_request_id: string;
  updated_at: string;
}

export interface SpecialLookupRequest {
  request_id: string;
  telegram_user_id: string;
  chat_id: string;
  province: string;
  county: string;
  request_label: string;
  bill_id_ciphertext: string;
  bill_id_hash: string;
  bill_id_last4: string;
  status: string;
  admin_note: string;
  provider_key: string;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  reminder_minutes: number;
  last_fetched_at: string | null;
  last_fetch_status: string;
  last_error: string;
  observed_region_id: string;
  observed_province: string;
  observed_county: string;
  provider_province: string;
  provider_county: string;
  provider_region: string;
  provider_region_source: string;
  provider_region_evidence: string;
  share_region_anonymously?: number;
}

export interface SpecialBillIdChangeRequest {
  change_id: string;
  request_id: string;
  telegram_user_id: string;
  chat_id: string;
  old_bill_id_last4: string;
  new_bill_id_ciphertext: string;
  new_bill_id_hash: string;
  new_bill_id_last4: string;
  status: string;
  admin_note: string;
  created_at: string;
  updated_at: string;
  decided_at: string | null;
  decided_by: string;
}

const SPECIAL_REQUEST_COLUMNS =
  "request_id, telegram_user_id, chat_id, province, county, request_label, " +
  "bill_id_ciphertext, bill_id_hash, bill_id_last4, status, admin_note, " +
  "provider_key, created_at, updated_at, decided_at, reminder_minutes, " +
  "last_fetched_at, last_fetch_status, last_error, observed_region_id, " +
  "observed_province, observed_county, provider_province, provider_county, " +
  "provider_region, provider_region_source, provider_region_evidence, " +
  "COALESCE(share_region_anonymously, 0) AS share_region_anonymously";

const BILL_CHANGE_COLUMNS =
  "change_id, request_id, telegram_user_id, chat_id, old_bill_id_last4, " +
  "new_bill_id_ciphertext, new_bill_id_hash, new_bill_id_last4, status, " +
  "admin_note, created_at, updated_at, decided_at, decided_by";

function normalizeDigits(value: string): string {
  return value
    .replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660));
}

export function normalizeBillId(value: string): string {
  return normalizeDigits(value).replace(/\D+/g, "");
}

export function maskBillId(last4: string): string {
  return `*********${last4}`;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function deriveKey(secret: string): Promise<CryptoKey> {
  if (secret.trim().length < 24) {
    throw new Error("BILL_ID_ENCRYPTION_KEY باید حداقل ۲۴ نویسه باشد.");
  }
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(secret),
  );
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function hashBillId(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

export async function protectBillId(
  env: Env,
  rawBillId: string,
): Promise<{ ciphertext: string; hash: string; last4: string }> {
  const normalized = normalizeBillId(rawBillId);
  if (normalized.length < 8 || normalized.length > 30) {
    throw new Error("شناسه قبض باید فقط عدد و بین ۸ تا ۳۰ رقم باشد.");
  }
  const secret = env.BILL_ID_ENCRYPTION_KEY?.trim();
  if (!secret) throw new Error("Secret BILL_ID_ENCRYPTION_KEY تنظیم نشده است.");
  const key = await deriveKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv },
      key,
      new TextEncoder().encode(normalized),
    ),
  );
  const packed = new Uint8Array(iv.length + encrypted.length);
  packed.set(iv, 0);
  packed.set(encrypted, iv.length);
  return {
    ciphertext: bytesToBase64(packed),
    hash: await hashBillId(normalized),
    last4: normalized.slice(-4),
  };
}

export async function revealBillId(env: Env, ciphertext: string): Promise<string> {
  const secret = env.BILL_ID_ENCRYPTION_KEY?.trim();
  if (!secret) throw new Error("Secret BILL_ID_ENCRYPTION_KEY تنظیم نشده است.");
  const packed = base64ToBytes(ciphertext);
  if (packed.length < 29) throw new Error("داده رمز‌شده نامعتبر است.");
  const key = await deriveKey(secret);
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: packed.slice(0, 12) },
    key,
    packed.slice(12),
  );
  return new TextDecoder().decode(decrypted);
}

export async function getSpecialLookupFlow(
  db: D1Database,
  telegramUserId: string,
): Promise<SpecialLookupFlow | null> {
  return db.prepare(
    "SELECT telegram_user_id, chat_id, state, province, county, request_label, " +
      "bill_id_ciphertext, bill_id_hash, bill_id_last4, target_request_id, updated_at " +
      "FROM special_lookup_flows WHERE telegram_user_id = ?",
  ).bind(telegramUserId).first<SpecialLookupFlow>();
}

export async function setSpecialLookupFlow(
  db: D1Database,
  telegramUserId: string,
  chatId: string,
  state: string,
  fields: Partial<Pick<SpecialLookupFlow,
    "province" | "county" | "request_label" | "bill_id_ciphertext" |
    "bill_id_hash" | "bill_id_last4" | "target_request_id">> = {},
): Promise<void> {
  const current = await getSpecialLookupFlow(db, telegramUserId);
  await db.prepare(
    "INSERT INTO special_lookup_flows " +
      "(telegram_user_id, chat_id, state, province, county, request_label, " +
      "bill_id_ciphertext, bill_id_hash, bill_id_last4, target_request_id, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(telegram_user_id) DO UPDATE SET chat_id = excluded.chat_id, " +
      "state = excluded.state, province = excluded.province, county = excluded.county, " +
      "request_label = excluded.request_label, bill_id_ciphertext = excluded.bill_id_ciphertext, " +
      "bill_id_hash = excluded.bill_id_hash, bill_id_last4 = excluded.bill_id_last4, " +
      "target_request_id = excluded.target_request_id, updated_at = excluded.updated_at",
  ).bind(
    telegramUserId,
    chatId,
    state,
    fields.province ?? current?.province ?? "",
    fields.county ?? current?.county ?? "",
    fields.request_label ?? current?.request_label ?? "",
    fields.bill_id_ciphertext ?? current?.bill_id_ciphertext ?? "",
    fields.bill_id_hash ?? current?.bill_id_hash ?? "",
    fields.bill_id_last4 ?? current?.bill_id_last4 ?? "",
    fields.target_request_id ?? current?.target_request_id ?? "",
    new Date().toISOString(),
  ).run();
}

export async function clearSpecialLookupFlow(
  db: D1Database,
  telegramUserId: string,
): Promise<void> {
  await db.prepare("DELETE FROM special_lookup_flows WHERE telegram_user_id = ?")
    .bind(telegramUserId).run();
}

export async function createSpecialLookupRequest(
  db: D1Database,
  flow: SpecialLookupFlow,
): Promise<SpecialLookupRequest> {
  const requestId = crypto.randomUUID().replaceAll("-", "");
  const now = new Date().toISOString();
  try {
    await db.prepare(
      "INSERT INTO special_lookup_requests " +
        "(request_id, telegram_user_id, chat_id, province, county, request_label, " +
        "bill_id_ciphertext, bill_id_hash, bill_id_last4, status, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    ).bind(
      requestId,
      flow.telegram_user_id,
      flow.chat_id,
      flow.province,
      flow.county,
      flow.request_label,
      flow.bill_id_ciphertext,
      flow.bill_id_hash,
      flow.bill_id_last4,
      now,
      now,
    ).run();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail.toLowerCase().includes("unique")) {
      throw new Error("برای این شناسه قبض قبلاً یک درخواست فعال یا در انتظار ثبت شده است.");
    }
    throw error;
  }
  const saved = await getSpecialLookupRequest(db, requestId);
  if (!saved) throw new Error("درخواست ذخیره نشد.");
  return saved;
}

export async function getSpecialLookupRequest(
  db: D1Database,
  requestId: string,
): Promise<SpecialLookupRequest | null> {
  return db.prepare(
    `SELECT ${SPECIAL_REQUEST_COLUMNS} FROM special_lookup_requests WHERE request_id = ?`,
  ).bind(requestId).first<SpecialLookupRequest>();
}

export async function getOwnedSpecialLookupRequest(
  db: D1Database,
  requestId: string,
  telegramUserId: string,
): Promise<SpecialLookupRequest | null> {
  return db.prepare(
    `SELECT ${SPECIAL_REQUEST_COLUMNS} FROM special_lookup_requests ` +
      "WHERE request_id = ? AND telegram_user_id = ?",
  ).bind(requestId, telegramUserId).first<SpecialLookupRequest>();
}

export async function listSpecialLookupRequests(
  db: D1Database,
  status = "pending",
  limit = 50,
): Promise<SpecialLookupRequest[]> {
  const result = await db.prepare(
    `SELECT ${SPECIAL_REQUEST_COLUMNS} FROM special_lookup_requests ` +
      "WHERE status = ? ORDER BY created_at DESC LIMIT ?",
  ).bind(status, limit).all<SpecialLookupRequest>();
  return result.results;
}

export async function listUserSpecialLookupRequests(
  db: D1Database,
  telegramUserId: string,
  limit = 10,
): Promise<SpecialLookupRequest[]> {
  const result = await db.prepare(
    `SELECT ${SPECIAL_REQUEST_COLUMNS} FROM special_lookup_requests ` +
      "WHERE telegram_user_id = ? ORDER BY created_at DESC LIMIT ?",
  ).bind(telegramUserId, limit).all<SpecialLookupRequest>();
  return result.results;
}

export async function countUserSpecialLookupRequests(
  db: D1Database,
  telegramUserId: string,
): Promise<number> {
  const row = await db.prepare(
    "SELECT COUNT(*) AS total FROM special_lookup_requests WHERE telegram_user_id = ?",
  ).bind(telegramUserId).first<{ total: number }>();
  return Number(row?.total ?? 0);
}

async function recordSpecialBillEditEvent(
  db: D1Database,
  requestId: string,
  telegramUserId: string,
  eventType: string,
  oldValue: string,
  newValue: string,
  actorUserId: string,
): Promise<void> {
  await db.prepare(
    "INSERT INTO special_bill_edit_events " +
      "(event_id, request_id, telegram_user_id, event_type, old_value, new_value, " +
      "actor_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  ).bind(
    crypto.randomUUID().replaceAll("-", ""),
    requestId,
    telegramUserId,
    eventType,
    oldValue.slice(0, 200),
    newValue.slice(0, 200),
    actorUserId,
    new Date().toISOString(),
  ).run();
}

export async function updateUserSpecialLookupMetadata(
  db: D1Database,
  requestId: string,
  telegramUserId: string,
  field: "request_label" | "province" | "county",
  rawValue: string,
): Promise<SpecialLookupRequest | null> {
  const request = await getOwnedSpecialLookupRequest(db, requestId, telegramUserId);
  if (!request) return null;
  const value = rawValue.trim();
  const maxLength = field === "request_label" ? 30 : 50;
  if (value.length < 2 || value.length > maxLength) {
    throw new Error(
      field === "request_label"
        ? "نام قبض باید بین ۲ تا ۳۰ نویسه باشد."
        : "نام استان یا شهرستان باید بین ۲ تا ۵۰ نویسه باشد.",
    );
  }
  const oldValue = request[field];
  if (oldValue === value) return request;
  const now = new Date().toISOString();
  await db.prepare(
    `UPDATE special_lookup_requests SET ${field} = ?, updated_at = ? ` +
      "WHERE request_id = ? AND telegram_user_id = ?",
  ).bind(value, now, requestId, telegramUserId).run();
  await recordSpecialBillEditEvent(
    db,
    requestId,
    telegramUserId,
    `${field}_updated`,
    oldValue,
    value,
    telegramUserId,
  );
  return getOwnedSpecialLookupRequest(db, requestId, telegramUserId);
}

export async function deleteUserSpecialLookupRequest(
  db: D1Database,
  requestId: string,
  telegramUserId: string,
): Promise<boolean> {
  const owned = await db.prepare(
    "SELECT request_id FROM special_lookup_requests " +
      "WHERE request_id = ? AND telegram_user_id = ?",
  ).bind(requestId, telegramUserId).first<{ request_id: string }>();
  if (!owned) return false;

  await db.batch([
    db.prepare(
      "DELETE FROM special_outage_reminders WHERE request_id = ?",
    ).bind(requestId),
    db.prepare(
      "DELETE FROM special_outage_change_events WHERE request_id = ?",
    ).bind(requestId),
    db.prepare(
      "DELETE FROM special_outage_results WHERE request_id = ?",
    ).bind(requestId),
    db.prepare(
      "DELETE FROM special_bill_id_change_requests WHERE request_id = ?",
    ).bind(requestId),
    db.prepare(
      "DELETE FROM special_bill_edit_events WHERE request_id = ?",
    ).bind(requestId),
    db.prepare(
      "DELETE FROM special_lookup_requests " +
        "WHERE request_id = ? AND telegram_user_id = ?",
    ).bind(requestId, telegramUserId),
  ]);
  return true;
}

export async function decideSpecialLookupRequest(
  db: D1Database,
  requestId: string,
  status: "active" | "rejected",
  adminNote = "",
): Promise<SpecialLookupRequest> {
  const now = new Date().toISOString();
  await db.prepare(
    "UPDATE special_lookup_requests SET status = ?, admin_note = ?, updated_at = ?, " +
      "decided_at = ? WHERE request_id = ? AND status = 'pending'",
  ).bind(status, adminNote.slice(0, 500), now, now, requestId).run();
  const saved = await getSpecialLookupRequest(db, requestId);
  if (!saved) throw new Error("درخواست پیدا نشد.");
  return saved;
}

export async function createSpecialBillIdChangeRequest(
  db: D1Database,
  flow: SpecialLookupFlow,
): Promise<SpecialBillIdChangeRequest> {
  const requestId = flow.target_request_id.trim();
  if (!requestId) throw new Error("قبض مقصد برای ویرایش مشخص نیست.");
  const request = await getOwnedSpecialLookupRequest(
    db,
    requestId,
    flow.telegram_user_id,
  );
  if (!request) throw new Error("قبض پیدا نشد یا متعلق به این حساب نیست.");
  if (!flow.bill_id_hash || !flow.bill_id_ciphertext || !flow.bill_id_last4) {
    throw new Error("شناسه قبض جدید کامل نیست.");
  }
  if (request.bill_id_hash === flow.bill_id_hash) {
    throw new Error("شناسه قبض جدید با شناسه فعلی یکسان است.");
  }

  const duplicate = await db.prepare(
    "SELECT request_id FROM special_lookup_requests " +
      "WHERE bill_id_hash = ? AND request_id <> ? " +
      "AND status IN ('pending', 'approved', 'active') LIMIT 1",
  ).bind(flow.bill_id_hash, requestId).first<{ request_id: string }>();
  if (duplicate) {
    throw new Error("این شناسه قبض قبلاً برای یک قبض فعال یا در انتظار ثبت شده است.");
  }

  const pendingDuplicate = await db.prepare(
    "SELECT change_id FROM special_bill_id_change_requests " +
      "WHERE new_bill_id_hash = ? AND status = 'pending' LIMIT 1",
  ).bind(flow.bill_id_hash).first<{ change_id: string }>();
  if (pendingDuplicate) {
    throw new Error("برای این شناسه قبض قبلاً درخواست تغییر در انتظار وجود دارد.");
  }

  const changeId = crypto.randomUUID().replaceAll("-", "");
  const now = new Date().toISOString();
  try {
    await db.prepare(
      "INSERT INTO special_bill_id_change_requests " +
        "(change_id, request_id, telegram_user_id, chat_id, old_bill_id_last4, " +
        "new_bill_id_ciphertext, new_bill_id_hash, new_bill_id_last4, status, " +
        "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
    ).bind(
      changeId,
      request.request_id,
      request.telegram_user_id,
      request.chat_id,
      request.bill_id_last4,
      flow.bill_id_ciphertext,
      flow.bill_id_hash,
      flow.bill_id_last4,
      now,
      now,
    ).run();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (detail.toLowerCase().includes("unique")) {
      throw new Error("برای این قبض یک درخواست تغییر شناسه در انتظار وجود دارد.");
    }
    throw error;
  }

  await recordSpecialBillEditEvent(
    db,
    request.request_id,
    request.telegram_user_id,
    "bill_id_change_requested",
    maskBillId(request.bill_id_last4),
    maskBillId(flow.bill_id_last4),
    request.telegram_user_id,
  );

  const saved = await getSpecialBillIdChangeRequest(db, changeId);
  if (!saved) throw new Error("درخواست تغییر شناسه ذخیره نشد.");
  return saved;
}

export async function getSpecialBillIdChangeRequest(
  db: D1Database,
  changeId: string,
): Promise<SpecialBillIdChangeRequest | null> {
  return db.prepare(
    `SELECT ${BILL_CHANGE_COLUMNS} FROM special_bill_id_change_requests ` +
      "WHERE change_id = ?",
  ).bind(changeId).first<SpecialBillIdChangeRequest>();
}

export async function getPendingSpecialBillIdChangeForRequest(
  db: D1Database,
  requestId: string,
  telegramUserId: string,
): Promise<SpecialBillIdChangeRequest | null> {
  return db.prepare(
    `SELECT ${BILL_CHANGE_COLUMNS} FROM special_bill_id_change_requests ` +
      "WHERE request_id = ? AND telegram_user_id = ? AND status = 'pending' " +
      "ORDER BY created_at DESC LIMIT 1",
  ).bind(requestId, telegramUserId).first<SpecialBillIdChangeRequest>();
}

export async function listPendingSpecialBillIdChangeRequests(
  db: D1Database,
  limit = 50,
): Promise<SpecialBillIdChangeRequest[]> {
  const result = await db.prepare(
    `SELECT ${BILL_CHANGE_COLUMNS} FROM special_bill_id_change_requests ` +
      "WHERE status = 'pending' ORDER BY created_at DESC LIMIT ?",
  ).bind(limit).all<SpecialBillIdChangeRequest>();
  return result.results;
}

export async function decideSpecialBillIdChangeRequest(
  db: D1Database,
  changeId: string,
  approved: boolean,
  adminUserId: string,
  adminNote = "",
): Promise<{
  change: SpecialBillIdChangeRequest;
  request: SpecialLookupRequest;
}> {
  const change = await getSpecialBillIdChangeRequest(db, changeId);
  if (!change || change.status !== "pending") {
    throw new Error("این درخواست تغییر دیگر در انتظار بررسی نیست.");
  }
  const request = await getSpecialLookupRequest(db, change.request_id);
  if (!request || request.telegram_user_id !== change.telegram_user_id) {
    throw new Error("قبض مرتبط با درخواست تغییر پیدا نشد.");
  }
  const now = new Date().toISOString();

  if (!approved) {
    await db.prepare(
      "UPDATE special_bill_id_change_requests SET status = 'rejected', " +
        "admin_note = ?, updated_at = ?, decided_at = ?, decided_by = ? " +
        "WHERE change_id = ? AND status = 'pending'",
    ).bind(adminNote.slice(0, 500), now, now, adminUserId, changeId).run();
    await recordSpecialBillEditEvent(
      db,
      request.request_id,
      request.telegram_user_id,
      "bill_id_change_rejected",
      maskBillId(change.old_bill_id_last4),
      maskBillId(change.new_bill_id_last4),
      adminUserId,
    );
  } else {
    const duplicate = await db.prepare(
      "SELECT request_id FROM special_lookup_requests " +
        "WHERE bill_id_hash = ? AND request_id <> ? " +
        "AND status IN ('pending', 'approved', 'active') LIMIT 1",
    ).bind(change.new_bill_id_hash, request.request_id)
      .first<{ request_id: string }>();
    if (duplicate) {
      throw new Error("شناسه جدید اکنون برای قبض دیگری فعال یا در انتظار است.");
    }

    await db.batch([
      db.prepare(
        "DELETE FROM special_outage_reminders WHERE request_id = ?",
      ).bind(request.request_id),
      db.prepare(
        "DELETE FROM special_outage_change_events WHERE request_id = ?",
      ).bind(request.request_id),
      db.prepare(
        "DELETE FROM special_outage_results WHERE request_id = ?",
      ).bind(request.request_id),
      db.prepare(
        "UPDATE special_lookup_requests SET bill_id_ciphertext = ?, " +
          "bill_id_hash = ?, bill_id_last4 = ?, last_fetched_at = NULL, " +
          "last_fetch_status = 'never', last_error = '', updated_at = ? " +
          "WHERE request_id = ? AND telegram_user_id = ?",
      ).bind(
        change.new_bill_id_ciphertext,
        change.new_bill_id_hash,
        change.new_bill_id_last4,
        now,
        request.request_id,
        request.telegram_user_id,
      ),
      db.prepare(
        "UPDATE special_bill_id_change_requests SET status = 'approved', " +
          "admin_note = ?, updated_at = ?, decided_at = ?, decided_by = ? " +
          "WHERE change_id = ? AND status = 'pending'",
      ).bind(adminNote.slice(0, 500), now, now, adminUserId, changeId),
      db.prepare(
        "INSERT INTO special_bill_edit_events " +
          "(event_id, request_id, telegram_user_id, event_type, old_value, new_value, " +
          "actor_user_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(
        crypto.randomUUID().replaceAll("-", ""),
        request.request_id,
        request.telegram_user_id,
        "bill_id_change_approved",
        maskBillId(change.old_bill_id_last4),
        maskBillId(change.new_bill_id_last4),
        adminUserId,
        now,
      ),
    ]);
  }

  const savedChange = await getSpecialBillIdChangeRequest(db, changeId);
  const savedRequest = await getSpecialLookupRequest(db, request.request_id);
  if (!savedChange || !savedRequest) {
    throw new Error("ذخیره تصمیم مدیر کامل نشد.");
  }
  return { change: savedChange, request: savedRequest };
}
