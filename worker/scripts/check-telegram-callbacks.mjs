import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDirectory = path.dirname(
  fileURLToPath(import.meta.url),
);
const workerRoot = path.resolve(
  scriptDirectory,
  "..",
);
const repositoryRoot = path.resolve(
  workerRoot,
  "..",
);

const telegram = fs.readFileSync(
  path.join(workerRoot, "src", "telegram.ts"),
  "utf8",
);
const config = fs.readFileSync(
  path.join(workerRoot, "src", "config.ts"),
  "utf8",
);
const workflow = fs.readFileSync(
  path.join(
    repositoryRoot,
    ".github",
    "workflows",
    "manual-operations.yml",
  ),
  "utf8",
);
const manualOperations = fs.readFileSync(
  path.join(workerRoot, "src", "manual-operations.ts"),
  "utf8",
);
const indexSource = fs.readFileSync(
  path.join(workerRoot, "src", "index.ts"),
  "utf8",
);
const syncSource = fs.readFileSync(
  path.join(workerRoot, "src", "sync.ts"),
  "utf8",
);

const databaseSource = fs.readFileSync(
  path.join(workerRoot, "src", "database.ts"),
  "utf8",
);
const featureControlsMigration = fs.readFileSync(
  path.join(
    workerRoot,
    "migrations",
    "0017_admin_feature_controls.sql",
  ),
  "utf8",
);
const regionsSource = fs.readFileSync(
  path.join(workerRoot, "src", "regions.ts"),
  "utf8",
);
const regionCatalogMigration = fs.readFileSync(
  path.join(
    workerRoot,
    "migrations",
    "0018_region_catalog.sql",
  ),
  "utf8",
);
const specialOutagesSource = fs.readFileSync(
  path.join(workerRoot, "src", "special-outages.ts"),
  "utf8",
);
const wranglerConfig = fs.readFileSync(
  path.join(workerRoot, "wrangler.jsonc"),
  "utf8",
);
const finalCityNotificationsMigration = fs.readFileSync(
  path.join(
    workerRoot,
    "migrations",
    "0019_final_city_notifications.sql",
  ),
  "utf8",
);
const servicePasswordsSource = fs.readFileSync(
  path.join(workerRoot, "src", "service-passwords.ts"),
  "utf8",
);
const typesSource = fs.readFileSync(
  path.join(workerRoot, "src", "types.ts"),
  "utf8",
);
const servicePasswordsMigration = fs.readFileSync(
  path.join(
    workerRoot,
    "migrations",
    "0020_admin_password_management.sql",
  ),
  "utf8",
);
const providerRegionMigration = fs.readFileSync(
  path.join(
    workerRoot,
    "migrations",
    "0021_provider_region_truth.sql",
  ),
  "utf8",
);
const barghemanFetchSource = fs.readFileSync(
  path.join(repositoryRoot, "bargheman_special_fetch.py"),
  "utf8",
);

const errors = [];

function requireText(source, value, label) {
  if (!source.includes(value)) {
    errors.push(`${label}: missing ${value}`);
  }
}

function requireOccurrences(source, value, minimum, label) {
  const count = source.split(value).length - 1;

  if (count < minimum) {
    errors.push(
      `${label}: ${value} occurs ${count} time(s), expected at least ${minimum}`,
    );
  }
}

requireText(
  config,
  'ADMIN_UPDATES_BUTTON = "🔄 مرکز بروزرسانی"',
  "admin menu button",
);
requireOccurrences(
  config,
  "ADMIN_UPDATES_BUTTON",
  2,
  "admin menu button wiring",
);

requireText(
  config,
  'NOTIFICATION_CENTER_BUTTON = "🔔 شهرهای من"',
  "notification center button",
);
requireOccurrences(
  config,
  "NOTIFICATION_CENTER_BUTTON",
  2,
  "notification center button wiring",
);

requireText(
  config,
  'ADMIN_FEATURE_CONTROLS_BUTTON = "⚙️ تنظیم قابلیت‌ها"',
  "admin feature controls button",
);
requireOccurrences(
  config,
  "ADMIN_FEATURE_CONTROLS_BUTTON",
  2,
  "admin feature controls button wiring",
);

requireText(
  config,
  'ADMIN_REGIONS_BUTTON = "🗺 کاتالوگ مناطق"',
  "admin region catalog button",
);
requireOccurrences(
  config,
  "ADMIN_REGIONS_BUTTON",
  2,
  "admin region catalog button wiring",
);

requireText(
  config,
  'ADMIN_PASSWORDS_BUTTON = "🔐 مدیریت رمزها"',
  "admin password management button",
);
requireOccurrences(
  config,
  "ADMIN_PASSWORDS_BUTTON",
  2,
  "admin password management button wiring",
);

for (const callback of [
  "ADMIN_PASSWORDS_CALLBACK",
  "ADMIN_PASSWORD_SERVICE_PREFIX",
  "ADMIN_PASSWORD_TOGGLE_PREFIX",
  "ADMIN_PASSWORD_CHANGE_PREFIX",
]) {
  requireOccurrences(
    telegram,
    callback,
    3,
    "admin password callback wiring",
  );
}

for (const table of [
  "service_password_settings",
  "service_password_grants",
  "service_password_attempts",
  "service_password_flows",
  "admin_password_change_flows",
  "admin_password_audit",
]) {
  requireText(
    servicePasswordsMigration,
    table,
    "service password migration",
  );
}

for (const functionName of [
  "verifyServicePassword",
  "changeServicePassword",
  "setServicePasswordEnabled",
  "recordServicePasswordFailure",
  "authorizeServicePassword",
]) {
  requireText(
    servicePasswordsSource,
    functionName,
    "service password implementation",
  );
}
requireText(
  servicePasswordsSource,
  'name: "PBKDF2"',
  "service password hashing",
);
requireOccurrences(
  telegram,
  "ensureProtectedServiceAccess",
  5,
  "protected service enforcement",
);

for (const callback of [
  "ADMIN_REGIONS_CALLBACK",
  "ADMIN_REGION_SHOW_PREFIX",
  "ADMIN_REGION_APPROVE_PREFIX",
  "ADMIN_REGION_DISABLE_PREFIX",
  "ADMIN_REGION_REJECT_PREFIX",
  "ADMIN_REGION_LINK_PREFIX",
  "ADMIN_REGION_LINK_CITY_PREFIX",
  "ADMIN_REGION_ADD_PREFIX",
  "ADMIN_REGION_ADD_PROVINCE_PREFIX",
]) {
  requireOccurrences(
    telegram,
    callback,
    3,
    "admin region catalog callback wiring",
  );
}

for (const table of [
  "region_catalog",
  "region_bill_links",
  "region_outage_observations",
  "region_catalog_audit",
]) {
  requireText(
    regionCatalogMigration,
    table,
    "region catalog migration",
  );
}

for (const functionName of [
  "recordRegionFetchObservation",
  "listRegionCatalog",
  "setRegionCatalogStatus",
  "linkRegionCatalogToCity",
]) {
  requireText(
    regionsSource,
    functionName,
    "region catalog implementation",
  );
}

requireOccurrences(
  specialOutagesSource,
  "recordRegionFetchObservation",
  3,
  "region fetch observation wiring",
);
for (const column of [
  "provider_province",
  "provider_county",
  "provider_region",
  "provider_region_source",
  "provider_region_evidence",
  "region_source",
  "source_region_label",
  "source_evidence",
]) {
  requireText(
    providerRegionMigration,
    column,
    "provider region migration",
  );
}
requireText(
  regionsSource,
  "region_source = 'provider_output'",
  "provider-derived region identity",
);
requireText(
  regionsSource,
  "listRegionBillDiagnostics",
  "region fetch diagnostics",
);
requireText(
  specialOutagesSource,
  "normalizeProviderRegion",
  "provider region payload normalization",
);
requireText(
  barghemanFetchSource,
  "provider_region_metadata",
  "provider region extraction",
);
requireText(
  barghemanFetchSource,
  '"provider_region": region_metadata',
  "provider region synchronization payload",
);
requireText(
  telegram,
  "فیلدهای واقعی خروجی برق‌من",
  "provider region evidence display",
);
requireText(
  telegram,
  "این رکورد قدیمی بر پایه انتخاب کاربر است",
  "legacy region approval guard",
);

for (const callback of [
  "ADMIN_FEATURES_CALLBACK",
  "ADMIN_FEATURE_GLOBAL_TOGGLE_PREFIX",
  "ADMIN_FEATURE_USER_PREFIX",
  "ADMIN_FEATURE_USER_SET_PREFIX",
]) {
  requireOccurrences(
    telegram,
    callback,
    3,
    "admin feature control callback wiring",
  );
}

for (const table of [
  "feature_controls",
  "user_feature_overrides",
  "admin_feature_control_audit",
]) {
  requireText(
    featureControlsMigration,
    table,
    "feature control migration",
  );
}

for (const feature of [
  '"notifications"',
  '"personalization"',
]) {
  requireText(
    databaseSource,
    feature,
    "feature enforcement",
  );
}

requireOccurrences(
  telegram,
  "isFeatureEnabledForUser",
  4,
  "notification and personalization enforcement",
);
requireText(
  databaseSource,
  "listTelegramUsersWithFeatureStatuses",
  "admin user feature status query",
);
requireText(
  databaseSource,
  "setGlobalFeatureEnabled",
  "global feature control persistence",
);
requireText(
  databaseSource,
  "setUserFeatureOverride",
  "user feature override persistence",
);

for (const callback of [
  "NOTIFICATION_CENTER_HOME_CALLBACK",
  "NOTIFICATION_CENTER_PROVINCES_CALLBACK",
  "NOTIFICATION_CENTER_PROVINCE_PREFIX",
  "NOTIFICATION_CENTER_TOGGLE_PREFIX",
  "NOTIFICATION_CENTER_ITEM_PREFIX",
]) {
  requireOccurrences(
    telegram,
    callback,
    3,
    "notification center callback wiring",
  );
}

requireOccurrences(
  indexSource,
  "runScheduledCityNotifications",
  2,
  "scheduled city notifications",
);
requireText(
  wranglerConfig,
  '"0 */3 * * *"',
  "three-hour city notification cron",
);
requireText(
  wranglerConfig,
  '"7,22,37,52 * * * *"',
  "quarter-hour reminder cron",
);
requireText(
  databaseSource,
  "claimCityNotificationEvents",
  "per-user event claim persistence",
);
requireText(
  databaseSource,
  "releaseCityNotificationClaims",
  "city notification claim release",
);
requireText(
  finalCityNotificationsMigration,
  "CREATE TABLE IF NOT EXISTS city_notification_claims",
  "city notification claim migration",
);
requireText(
  telegram,
  "خلاصه سه‌ساعته شهرهای من",
  "three-hour aggregate user message",
);

if (telegram.includes("env.NOTIFY_CHAT_ID?.trim()")) {
  errors.push(
    "legacy city-wide NOTIFY_CHAT_ID broadcast still exists",
  );
}

const adminCallbacks = [
  "ADMIN_UPDATES_CALLBACK",
  "ADMIN_UPDATE_STATUS_CALLBACK",
  "ADMIN_FETCH_ALL_CALLBACK",
  "ADMIN_FETCH_CITIES_CALLBACK",
  "ADMIN_FETCH_SPECIAL_CALLBACK",
];

for (const callback of adminCallbacks) {
  requireOccurrences(
    telegram,
    callback,
    3,
    "admin callback wiring",
  );
}

const confirmationPrefixes = [
  "SUPPORT_TETHER_APPROVE_CONFIRM_PREFIX",
  "SUPPORT_TETHER_REJECT_CONFIRM_PREFIX",
];

for (const callback of confirmationPrefixes) {
  requireOccurrences(
    telegram,
    callback,
    3,
    "support confirmation callback wiring",
  );
}

for (const operation of [
  "fetch_all",
  "fetch_cities",
  "fetch_special",
  "discover_pending",
  "discover_all",
]) {
  requireText(
    telegram,
    `"${operation}"`,
    "Telegram operation",
  );
  requireText(
    workflow,
    `- ${operation}`,
    "Workflow operation",
  );
}

if (telegram.includes("با سیاست Snapshot همگام")) {
  errors.push(
    "legacy Snapshot wording still exists in Telegram messages",
  );
}

for (const [label, source] of [
  ["manual-operations.ts", manualOperations],
  ["index.ts", indexSource],
  ["manual-operations.yml", workflow],
]) {
  if (source.includes("????")) {
    errors.push(`${label}: corrupted question-mark text exists`);
  }
}

if (syncSource.includes("clearPendingCitySnapshot")) {
  errors.push(
    "sync.ts: active or older fetch can still clear pending delta rows",
  );
}

for (const decision of [
  "delta_empty_preserved_pending",
  "ignored_older_pending_date",
  "delta_pending_before_activation",
]) {
  requireText(
    syncSource,
    `"${decision}"`,
    "delta pending decision",
  );
}


requireText(
  typesSource,
  "SERVICE_PASSWORD_PEPPER?: string",
  "service password pepper environment binding",
);
requireText(
  servicePasswordsSource,
  'name: "HMAC", hash: "SHA-256"',
  "fast service password hashing",
);
requireText(
  telegram,
  "servicePasswordPepper(env)",
  "service password pepper wiring",
);

if (errors.length > 0) {
  console.error("Telegram callback audit failed:");
  for (const error of errors) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

console.log(
  "Telegram callback and update-center audit passed.",
);
