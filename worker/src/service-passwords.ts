import type { D1Database } from "./types";

export type ProtectedServiceKey = "special_lookup" | "personal_outage";

export interface ServicePasswordSetting {
  service_key: ProtectedServiceKey;
  is_enabled: number;
  password_hash: string;
  password_salt: string;
  password_iterations: number;
  password_version: number;
  uses_legacy_env: number;
  updated_by: string;
  updated_at: string;
}

export interface ServicePasswordFlow {
  telegram_user_id: string;
  chat_id: string;
  service_key: ProtectedServiceKey;
  created_at: string;
  updated_at: string;
}

export interface AdminPasswordChangeFlow {
  admin_telegram_user_id: string;
  chat_id: string;
  service_key: ProtectedServiceKey;
  state: "awaiting_first" | "awaiting_confirmation";
  first_password_hash: string;
  first_password_salt: string;
  password_iterations: number;
  created_at: string;
  updated_at: string;
}

export interface AdminPasswordAuditRecord {
  id: string;
  admin_telegram_user_id: string;
  service_key: ProtectedServiceKey;
  action_type: "enable" | "disable" | "change_password";
  previous_enabled: number;
  new_enabled: number;
  previous_version: number;
  new_version: number;
  created_at: string;
}

export interface ServicePasswordFailureState {
  attempts: number;
  lockedUntil: string | null;
}

const HMAC_PASSWORD_MARKER = 0;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function base64ToBytes(value: string): Uint8Array<ArrayBuffer> {
  const binary = atob(value);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

function randomSalt(): string {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return bytesToBase64(bytes);
}

function secureBytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  const maximum = Math.max(left.length, right.length);
  let difference = left.length ^ right.length;
  for (let index = 0; index < maximum; index += 1) {
    difference |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return difference === 0;
}

function secureTextEqual(left: string, right: string): boolean {
  return secureBytesEqual(
    new TextEncoder().encode(left),
    new TextEncoder().encode(right),
  );
}

async function derivePasswordHash(
  password: string,
  saltBase64: string,
  iterations: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: base64ToBytes(saltBase64),
      iterations,
    },
    key,
    256,
  );
  return bytesToBase64(new Uint8Array(bits));
}

function requirePasswordPepper(passwordPepper: string): string {
  const normalized = passwordPepper.trim();
  if (!normalized) {
    throw new Error("SERVICE_PASSWORD_PEPPER is not configured.");
  }
  return normalized;
}

async function deriveHmacPasswordHash(
  password: string,
  saltBase64: string,
  passwordPepper: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(requirePasswordPepper(passwordPepper)),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const payload = new TextEncoder().encode(`${saltBase64}\u0000${password}`);
  const signature = await crypto.subtle.sign("HMAC", key, payload);
  return bytesToBase64(new Uint8Array(signature));
}

async function deriveStoredPasswordHash(
  password: string,
  saltBase64: string,
  iterations: number,
  passwordPepper: string,
): Promise<string> {
  if (iterations === HMAC_PASSWORD_MARKER) {
    return deriveHmacPasswordHash(password, saltBase64, passwordPepper);
  }
  return derivePasswordHash(password, saltBase64, iterations);
}

async function hashPassword(
  password: string,
  passwordPepper: string,
): Promise<{ hash: string; salt: string; iterations: number }> {
  const salt = randomSalt();
  const hash = await deriveHmacPasswordHash(password, salt, passwordPepper);
  return { hash, salt, iterations: HMAC_PASSWORD_MARKER };
}

export function servicePasswordLabel(serviceKey: ProtectedServiceKey): string {
  return serviceKey === "special_lookup" ? "قبض من" : "خاموشی من";
}

export function servicePasswordCode(serviceKey: ProtectedServiceKey): "b" | "o" {
  return serviceKey === "special_lookup" ? "b" : "o";
}

export function servicePasswordKeyFromCode(
  value: string,
): ProtectedServiceKey | null {
  if (value === "b") return "special_lookup";
  if (value === "o") return "personal_outage";
  return null;
}

export async function listServicePasswordSettings(
  db: D1Database,
): Promise<ServicePasswordSetting[]> {
  const result = await db.prepare(
    "SELECT service_key, is_enabled, password_hash, password_salt, " +
      "password_iterations, password_version, uses_legacy_env, updated_by, updated_at " +
      "FROM service_password_settings ORDER BY service_key",
  ).all<ServicePasswordSetting>();
  return result.results;
}

export async function getServicePasswordSetting(
  db: D1Database,
  serviceKey: ProtectedServiceKey,
): Promise<ServicePasswordSetting> {
  const setting = await db.prepare(
    "SELECT service_key, is_enabled, password_hash, password_salt, " +
      "password_iterations, password_version, uses_legacy_env, updated_by, updated_at " +
      "FROM service_password_settings WHERE service_key = ?",
  ).bind(serviceKey).first<ServicePasswordSetting>();
  if (!setting) throw new Error("تنظیم رمز سرویس پیدا نشد.");
  return setting;
}

export function servicePasswordConfigured(
  setting: ServicePasswordSetting,
  legacyPassword: string,
  passwordPepper: string,
): boolean {
  if (setting.password_hash && setting.password_salt) {
    return setting.password_iterations !== HMAC_PASSWORD_MARKER ||
      passwordPepper.trim().length > 0;
  }
  return setting.uses_legacy_env === 1 && legacyPassword.trim().length > 0;
}

export async function verifyServicePassword(
  setting: ServicePasswordSetting,
  password: string,
  legacyPassword: string,
  passwordPepper: string,
): Promise<boolean> {
  if (setting.password_hash && setting.password_salt) {
    const candidate = await deriveStoredPasswordHash(
      password,
      setting.password_salt,
      setting.password_iterations,
      passwordPepper,
    );
    return secureBytesEqual(
      base64ToBytes(candidate),
      base64ToBytes(setting.password_hash),
    );
  }
  return setting.uses_legacy_env === 1 &&
    legacyPassword.length > 0 &&
    secureTextEqual(password, legacyPassword);
}

export async function isServicePasswordAuthorized(
  db: D1Database,
  telegramUserId: string,
  setting: ServicePasswordSetting,
): Promise<boolean> {
  if (setting.is_enabled !== 1) return true;
  const row = await db.prepare(
    "SELECT password_version FROM service_password_grants " +
      "WHERE telegram_user_id = ? AND service_key = ?",
  ).bind(telegramUserId, setting.service_key).first<{ password_version: number }>();
  return row?.password_version === setting.password_version;
}

export async function authorizeServicePassword(
  db: D1Database,
  telegramUserId: string,
  setting: ServicePasswordSetting,
): Promise<void> {
  const now = new Date().toISOString();
  const statements = [
    db.prepare(
      "INSERT INTO service_password_grants " +
        "(telegram_user_id, service_key, password_version, authorized_at) " +
        "VALUES (?, ?, ?, ?) " +
        "ON CONFLICT(telegram_user_id, service_key) DO UPDATE SET " +
        "password_version = excluded.password_version, authorized_at = excluded.authorized_at",
    ).bind(telegramUserId, setting.service_key, setting.password_version, now),
    db.prepare(
      "DELETE FROM service_password_attempts WHERE telegram_user_id = ? AND service_key = ?",
    ).bind(telegramUserId, setting.service_key),
  ];
  if (setting.service_key === "personal_outage") {
    statements.push(
      db.prepare(
        "UPDATE telegram_users SET is_authorized = 1, authorized_at = ?, revoked_at = NULL, " +
          "failed_password_attempts = 0, password_window_started_at = NULL, locked_until = NULL " +
          "WHERE telegram_user_id = ?",
      ).bind(now, telegramUserId),
    );
  }
  await db.batch(statements);
}

export async function getServicePasswordLock(
  db: D1Database,
  telegramUserId: string,
  serviceKey: ProtectedServiceKey,
): Promise<string | null> {
  const row = await db.prepare(
    "SELECT locked_until FROM service_password_attempts " +
      "WHERE telegram_user_id = ? AND service_key = ?",
  ).bind(telegramUserId, serviceKey).first<{ locked_until: string | null }>();
  return row?.locked_until ?? null;
}

export async function recordServicePasswordFailure(
  db: D1Database,
  telegramUserId: string,
  serviceKey: ProtectedServiceKey,
): Promise<ServicePasswordFailureState> {
  const row = await db.prepare(
    "SELECT failed_attempts, window_started_at FROM service_password_attempts " +
      "WHERE telegram_user_id = ? AND service_key = ?",
  ).bind(telegramUserId, serviceKey).first<{
    failed_attempts: number;
    window_started_at: string | null;
  }>();
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const windowStartMs = row?.window_started_at
    ? Date.parse(row.window_started_at)
    : Number.NaN;
  const expired = !Number.isFinite(windowStartMs) ||
    nowMs - windowStartMs >= FAILURE_WINDOW_MS;
  const attempts = expired ? 1 : Math.max(0, row?.failed_attempts ?? 0) + 1;
  const windowStartedAt = expired ? now : (row?.window_started_at ?? now);
  const lockedUntil = attempts >= MAX_FAILURES
    ? new Date(nowMs + FAILURE_WINDOW_MS).toISOString()
    : null;
  await db.prepare(
    "INSERT INTO service_password_attempts " +
      "(telegram_user_id, service_key, failed_attempts, window_started_at, locked_until, updated_at) " +
      "VALUES (?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(telegram_user_id, service_key) DO UPDATE SET " +
      "failed_attempts = excluded.failed_attempts, " +
      "window_started_at = excluded.window_started_at, " +
      "locked_until = excluded.locked_until, updated_at = excluded.updated_at",
  ).bind(
    telegramUserId,
    serviceKey,
    attempts,
    windowStartedAt,
    lockedUntil,
    now,
  ).run();
  return { attempts, lockedUntil };
}

export async function setServicePasswordFlow(
  db: D1Database,
  telegramUserId: string,
  chatId: string,
  serviceKey: ProtectedServiceKey,
): Promise<void> {
  const now = new Date().toISOString();
  await db.prepare(
    "INSERT INTO service_password_flows " +
      "(telegram_user_id, chat_id, service_key, created_at, updated_at) " +
      "VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT(telegram_user_id) DO UPDATE SET chat_id = excluded.chat_id, " +
      "service_key = excluded.service_key, updated_at = excluded.updated_at",
  ).bind(telegramUserId, chatId, serviceKey, now, now).run();
}

export async function getServicePasswordFlow(
  db: D1Database,
  telegramUserId: string,
): Promise<ServicePasswordFlow | null> {
  return db.prepare(
    "SELECT telegram_user_id, chat_id, service_key, created_at, updated_at " +
      "FROM service_password_flows WHERE telegram_user_id = ?",
  ).bind(telegramUserId).first<ServicePasswordFlow>();
}

export async function clearServicePasswordFlow(
  db: D1Database,
  telegramUserId: string,
): Promise<void> {
  await db.prepare(
    "DELETE FROM service_password_flows WHERE telegram_user_id = ?",
  ).bind(telegramUserId).run();
}

export async function setServicePasswordEnabled(
  db: D1Database,
  serviceKey: ProtectedServiceKey,
  enabled: boolean,
  adminTelegramUserId: string,
): Promise<ServicePasswordSetting> {
  const current = await getServicePasswordSetting(db, serviceKey);
  const now = new Date().toISOString();
  await db.batch([
    db.prepare(
      "UPDATE service_password_settings SET is_enabled = ?, updated_by = ?, updated_at = ? " +
        "WHERE service_key = ?",
    ).bind(enabled ? 1 : 0, adminTelegramUserId, now, serviceKey),
    db.prepare(
      "INSERT INTO admin_password_audit " +
        "(id, admin_telegram_user_id, service_key, action_type, previous_enabled, " +
        "new_enabled, previous_version, new_version, created_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).bind(
      crypto.randomUUID().replaceAll("-", ""),
      adminTelegramUserId,
      serviceKey,
      enabled ? "enable" : "disable",
      current.is_enabled,
      enabled ? 1 : 0,
      current.password_version,
      current.password_version,
      now,
    ),
  ]);
  return getServicePasswordSetting(db, serviceKey);
}

export async function changeServicePassword(
  db: D1Database,
  serviceKey: ProtectedServiceKey,
  password: string,
  adminTelegramUserId: string,
  passwordPepper: string,
): Promise<ServicePasswordSetting> {
  const current = await getServicePasswordSetting(db, serviceKey);
  const protectedPassword = await hashPassword(password, passwordPepper);
  const now = new Date().toISOString();
  const nextVersion = current.password_version + 1;
  const statements = [
    db.prepare(
      "UPDATE service_password_settings SET password_hash = ?, password_salt = ?, " +
        "password_iterations = ?, password_version = ?, uses_legacy_env = 0, " +
        "updated_by = ?, updated_at = ? WHERE service_key = ?",
    ).bind(
      protectedPassword.hash,
      protectedPassword.salt,
      protectedPassword.iterations,
      nextVersion,
      adminTelegramUserId,
      now,
      serviceKey,
    ),
    db.prepare(
      "DELETE FROM service_password_grants WHERE service_key = ?",
    ).bind(serviceKey),
    db.prepare(
      "DELETE FROM service_password_attempts WHERE service_key = ?",
    ).bind(serviceKey),
    db.prepare(
      "DELETE FROM service_password_flows WHERE service_key = ?",
    ).bind(serviceKey),
    db.prepare(
      "INSERT INTO admin_password_audit " +
        "(id, admin_telegram_user_id, service_key, action_type, previous_enabled, " +
        "new_enabled, previous_version, new_version, created_at) " +
        "VALUES (?, ?, ?, 'change_password', ?, ?, ?, ?, ?)",
    ).bind(
      crypto.randomUUID().replaceAll("-", ""),
      adminTelegramUserId,
      serviceKey,
      current.is_enabled,
      current.is_enabled,
      current.password_version,
      nextVersion,
      now,
    ),
  ];
  if (serviceKey === "personal_outage") {
    statements.push(
      db.prepare(
        "UPDATE telegram_users SET is_authorized = 0, revoked_at = ?, " +
          "failed_password_attempts = 0, password_window_started_at = NULL, locked_until = NULL",
      ).bind(now),
    );
  }
  await db.batch(statements);
  return getServicePasswordSetting(db, serviceKey);
}

export async function startAdminPasswordChangeFlow(
  db: D1Database,
  adminTelegramUserId: string,
  chatId: string,
  serviceKey: ProtectedServiceKey,
): Promise<void> {
  const now = new Date().toISOString();
  await db.prepare(
    "INSERT INTO admin_password_change_flows " +
      "(admin_telegram_user_id, chat_id, service_key, state, first_password_hash, " +
      "first_password_salt, password_iterations, created_at, updated_at) " +
      "VALUES (?, ?, ?, 'awaiting_first', '', '', ?, ?, ?) " +
      "ON CONFLICT(admin_telegram_user_id) DO UPDATE SET chat_id = excluded.chat_id, " +
      "service_key = excluded.service_key, state = 'awaiting_first', " +
      "first_password_hash = '', first_password_salt = '', " +
      "password_iterations = excluded.password_iterations, updated_at = excluded.updated_at",
  ).bind(
    adminTelegramUserId,
    chatId,
    serviceKey,
    HMAC_PASSWORD_MARKER,
    now,
    now,
  ).run();
}

export async function getAdminPasswordChangeFlow(
  db: D1Database,
  adminTelegramUserId: string,
): Promise<AdminPasswordChangeFlow | null> {
  return db.prepare(
    "SELECT admin_telegram_user_id, chat_id, service_key, state, first_password_hash, " +
      "first_password_salt, password_iterations, created_at, updated_at " +
      "FROM admin_password_change_flows WHERE admin_telegram_user_id = ?",
  ).bind(adminTelegramUserId).first<AdminPasswordChangeFlow>();
}

export async function storeAdminPasswordConfirmation(
  db: D1Database,
  adminTelegramUserId: string,
  password: string,
  passwordPepper: string,
): Promise<void> {
  const protectedPassword = await hashPassword(password, passwordPepper);
  await db.prepare(
    "UPDATE admin_password_change_flows SET state = 'awaiting_confirmation', " +
      "first_password_hash = ?, first_password_salt = ?, password_iterations = ?, " +
      "updated_at = ? WHERE admin_telegram_user_id = ?",
  ).bind(
    protectedPassword.hash,
    protectedPassword.salt,
    protectedPassword.iterations,
    new Date().toISOString(),
    adminTelegramUserId,
  ).run();
}

export async function confirmAdminPasswordMatches(
  flow: AdminPasswordChangeFlow,
  password: string,
  passwordPepper: string,
): Promise<boolean> {
  if (!flow.first_password_hash || !flow.first_password_salt) return false;
  const candidate = await deriveStoredPasswordHash(
    password,
    flow.first_password_salt,
    flow.password_iterations,
    passwordPepper,
  );
  return secureBytesEqual(
    base64ToBytes(candidate),
    base64ToBytes(flow.first_password_hash),
  );
}

export async function clearAdminPasswordChangeFlow(
  db: D1Database,
  adminTelegramUserId: string,
): Promise<void> {
  await db.prepare(
    "DELETE FROM admin_password_change_flows WHERE admin_telegram_user_id = ?",
  ).bind(adminTelegramUserId).run();
}

export async function listAdminPasswordAudit(
  db: D1Database,
  limit = 8,
): Promise<AdminPasswordAuditRecord[]> {
  const result = await db.prepare(
    "SELECT id, admin_telegram_user_id, service_key, action_type, " +
      "previous_enabled, new_enabled, previous_version, new_version, created_at " +
      "FROM admin_password_audit ORDER BY created_at DESC LIMIT ?",
  ).bind(Math.min(Math.max(limit, 1), 50)).all<AdminPasswordAuditRecord>();
  return result.results;
}
