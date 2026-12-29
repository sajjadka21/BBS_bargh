import {
  getAdminSystemStats,
  getOutageNumberAnalysis,
  listSyncStatuses,
  listTelegramUsersWithFeatureStatuses,
  revokeTelegramUser,
  runDatabaseMaintenance,
} from "./database";
import { renderAdminDashboardHtml } from "./dashboard";
import { listRegionCatalog } from "./regions";
import {
  createBulkDiscoveryBatch,
  createCitySourceProposal,
  listActiveCityConfigs,
  listManagedCities,
  listPendingDiscoveryCities,
  parseBulkDiscoverySummary,
} from "./cities";
import { cityByKey, setRuntimeCities } from "./config";
import {
  getTelegramWebhookInfo,
  handleTelegramUpdate,
  notifyAdminProviderHealth,
  notifySpecialOutageChanges,
  runScheduledCityNotifications,
  runScheduledPersonalReminders,
  runScheduledSpecialReminders,
  setTelegramWebhook,
} from "./telegram";
import { synchronizeSnapshots } from "./sync";
import { syncParsyarPowerOutage } from "./parsyar-power";
import {
  completeManualOperation,
  dispatchManualOperation,
  listManualOperationRuns,
  markManualOperationStarted,
  markWaitingManualOperations,
  type ManualOperationType,
} from "./manual-operations";
import {
  listSpecialFetchTargets,
  setSpecialRequestAnonymousSharing,
  synchronizeSpecialOutages,
  updateProviderHealth,
} from "./special-outages";
import type {
  Env,
  ExecutionContextLike,
  ScheduledControllerLike,
  TelegramUpdate,
} from "./types";

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function unauthorized(): Response {
  return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
}

function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function hasBearerSecret(request: Request, expected: string): boolean {
  return request.headers.get("authorization") === `Bearer ${expected}`;
}

async function parseJson(request: Request): Promise<unknown> {
  const contentType = request.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new Error("Content-Type must be application/json.");
  }
  return request.json();
}

function parseAnalysisLimit(value: string | null): number {
  if (!value) return 200;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error("limit must be a positive integer.");
  }
  return Math.min(parsed, 500);
}

function parsePositiveIds(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .sort((a, b) => a - b);
}

async function refreshRuntimeCities(env: Env): Promise<void> {
  const cities = await listActiveCityConfigs(env.DB);
  setRuntimeCities(cities);
}

async function callTelegram(
  env: Env,
  method: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const response = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
    {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
    },
  );
  if (!response.ok) {
    throw new Error(`Telegram ${method} failed with HTTP ${response.status}.`);
  }
}

async function notifyAdminDiscoveryProposal(
  env: Env,
  proposal: {
    proposal_id: string;
    city_label: string;
    source_ids_json: string;
    error_text: string;
  },
): Promise<void> {
  const adminId = env.ADMIN_TELEGRAM_USER_ID?.trim() ?? "";
  if (!adminId) return;
  const ids = parsePositiveIds(JSON.parse(proposal.source_ids_json || "[]"));
  const text = proposal.error_text
    ? [
        "⚠️ <b>کشف خودکار منابع شهر ناموفق بود</b>",
        `🏙 <b>شهر:</b> ${escapeHtml(proposal.city_label)}`,
        `📝 <b>خطا:</b> ${escapeHtml(proposal.error_text)}`,
        "",
        "می‌توانید از بخش مدیریت شهرها شماره‌ها را دستی وارد کنید.",
      ].join("\n")
    : [
        "🔎 <b>شماره‌های منبع Maztozi پیدا شد</b>",
        `🏙 <b>شهر:</b> ${escapeHtml(proposal.city_label)}`,
        `🔢 <b>شماره‌ها:</b> ${ids.join("، ") || "هیچ موردی"}`,
        "",
        "پس از تأیید، شهر فعال می‌شود و می‌توانید از پنل مدیریت «Fetch کامل الان» را اجرا کنید.",
      ].join("\n");
  const replyMarkup = proposal.error_text
    ? undefined
    : {
        inline_keyboard: [
          [
            {
              text: "✅ تأیید و فعال‌سازی",
              callback_data: `admin_city_accept:${proposal.proposal_id}`,
            },
            {
              text: "❌ رد",
              callback_data: `admin_city_reject:${proposal.proposal_id}`,
            },
          ],
          [{ text: "🏠 منوی اصلی", callback_data: "go_main" }],
        ],
      };
  await callTelegram(env, "sendMessage", {
    chat_id: adminId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
}


async function notifyAdminBulkDiscovery(
  env: Env,
  batch: {
    batch_id: string;
    discovered_city_count: number;
    clean_city_count: number;
    conflict_count: number;
    error_count: number;
    summary_json: string;
  },
): Promise<void> {
  const adminId = env.ADMIN_TELEGRAM_USER_ID?.trim() ?? "";
  if (!adminId) return;
  const summary = parseBulkDiscoverySummary(batch as never);
  const conflictLines = summary.conflicts.slice(0, 8).map(
    (row) => `• ${escapeHtml(row.label)}: ${escapeHtml(row.detail)}`,
  );
  const errorLines = summary.errors.slice(0, 8).map(
    (row) => `• ${escapeHtml(row.label)}: ${escapeHtml(row.detail)}`,
  );
  const text = [
    "🌐 <b>کشف همه شهرهای Maztozi پایان یافت</b>",
    "",
    `🏙 <b>شهرهای بررسی‌شده:</b> ${batch.discovered_city_count}`,
    `✅ <b>قابل اعمال:</b> ${batch.clean_city_count}`,
    `⚠️ <b>دارای تداخل:</b> ${batch.conflict_count}`,
    `❌ <b>ناموفق:</b> ${batch.error_count}`,
    ...(conflictLines.length ? ["", "<b>تداخل‌ها:</b>", ...conflictLines] : []),
    ...(errorLines.length ? ["", "<b>خطاها:</b>", ...errorLines] : []),
    "",
    "با تأیید، فقط موارد بدون تداخل ذخیره و فعال می‌شوند. هیچ شهر فعلی خودکار حذف نمی‌شود.",
  ].join("\n");
  await callTelegram(env, "sendMessage", {
    chat_id: adminId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "✅ اعمال موارد سالم",
            callback_data: `admin_bulk_accept:${batch.batch_id}`,
          },
          {
            text: "❌ رد همه",
            callback_data: `admin_bulk_reject:${batch.batch_id}`,
          },
        ],
        [{ text: "🏠 منوی اصلی", callback_data: "go_main" }],
      ],
    },
  });
}

function manualOperationLabel(
  operationType: string,
): string {
  if (operationType === "fetch_all") {
    return "بروزرسانی همه";
  }

  if (
    operationType === "fetch_cities" ||
    operationType === "fetch"
  ) {
    return "بروزرسانی شهرهای Maztozi";
  }

  if (operationType === "fetch_special") {
    return "بروزرسانی قبض‌های فعال";
  }

  if (operationType === "discover_pending") {
    return "کشف شهرهای در انتظار";
  }

  if (operationType === "discover_all") {
    return "کشف همه شهرستان‌های Maztozi";
  }

  return operationType;
}

async function notifyAdminManualOperationStarted(
  env: Env,
  operation: {
    operation_id: string;
    operation_type: string;
    run_url: string;
  },
): Promise<void> {
  const adminId = env.ADMIN_TELEGRAM_USER_ID?.trim() ?? "";

  if (!adminId) {
    return;
  }

  await callTelegram(env, "sendMessage", {
    chat_id: adminId,
    text: [
      "▶️ <b>عملیات روی Runner شروع شد</b>",
      `نوع: ${escapeHtml(
        manualOperationLabel(operation.operation_type),
      )}`,
      `شناسه: <code>${escapeHtml(operation.operation_id)}</code>`,
      operation.run_url
        ? `🔗 ${escapeHtml(operation.run_url)}`
        : "",
    ].filter(Boolean).join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });
}

async function notifyAdminWaitingManualOperations(
  env: Env,
): Promise<number> {
  const waiting = await markWaitingManualOperations(env.DB);
  const adminId = env.ADMIN_TELEGRAM_USER_ID?.trim() ?? "";

  if (!adminId || waiting.length === 0) {
    return waiting.length;
  }

  await callTelegram(env, "sendMessage", {
    chat_id: adminId,
    text: [
      "💻 <b>Runner هنوز در دسترس نیست</b>",
      "",
      ...waiting.map(
        (operation) =>
          `• ${escapeHtml(
            manualOperationLabel(operation.operation_type),
          )} — <code>${escapeHtml(
            operation.operation_id.slice(0, 8),
          )}</code>`,
      ),
      "",
      "عملیات در صف GitHub باقی می‌ماند.",
      "لپ‌تاپ باید روشن، آنلاین و Runner ویندوز در حال اجرا باشد.",
    ].join("\n"),
    parse_mode: "HTML",
  });

  return waiting.length;
}

async function notifyAdminManualOperationResult(
  env: Env,
  operation: {
    operation_id: string;
    operation_type: string;
    run_url: string;
  } | null,
  ok: boolean,
  errorText: string,
): Promise<void> {
  const adminId = env.ADMIN_TELEGRAM_USER_ID?.trim() ?? "";

  if (!adminId) {
    return;
  }

  const operationId = operation?.operation_id ?? "نامشخص";
  const operationType = operation?.operation_type ?? "نامشخص";
  const runUrl = operation?.run_url ?? "";

  await callTelegram(env, "sendMessage", {
    chat_id: adminId,
    text: [
      ok
        ? "✅ <b>عملیات با موفقیت پایان یافت</b>"
        : "⚠️ <b>عملیات ناموفق بود</b>",
      `نوع: ${escapeHtml(
        manualOperationLabel(operationType),
      )}`,
      `شناسه: <code>${escapeHtml(operationId)}</code>`,
      !ok
        ? `خطا: ${escapeHtml(
            errorText || "خطای نامشخص",
          )}`
        : "",
      runUrl
        ? `🔗 ${escapeHtml(runUrl)}`
        : "",
    ].filter(Boolean).join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          {
            text: "🏠 منوی اصلی",
            callback_data: "go_main",
          },
        ],
      ],
    },
  });
}

async function route(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);

  if (
    request.method === "GET" &&
    (url.pathname === "/dashboard" || url.pathname === "/admin/dashboard")
  ) {
    return new Response(renderAdminDashboardHtml(), {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    });
  }

  if (request.method === "GET" && url.pathname === "/admin/overview") {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    await refreshRuntimeCities(env);
    const [
      stats,
      cities,
      managedCities,
      users,
      operations,
      regions,
      providerHealthResult,
      specialRequestsResult,
    ] = await Promise.all([
      getAdminSystemStats(env.DB),
      listSyncStatuses(env.DB),
      listManagedCities(env.DB),
      listTelegramUsersWithFeatureStatuses(env.DB),
      listManualOperationRuns(env.DB, 15),
      listRegionCatalog(env.DB),
      env.DB.prepare(
        "SELECT provider_key, status, detail, token_expires_at, checked_at " +
          "FROM provider_health ORDER BY provider_key",
      ).all<Record<string, unknown>>(),
      env.DB.prepare(
        "SELECT request_id, province, county, request_label, bill_id_last4, status, " +
          "last_fetched_at, last_fetch_status, last_error, " +
          "COALESCE(share_region_anonymously, 0) AS share_region_anonymously " +
          "FROM special_lookup_requests ORDER BY created_at DESC LIMIT 100",
      ).all<Record<string, unknown>>(),
    ]);

    return jsonResponse({
      ok: true,
      now: new Date().toISOString(),
      stats,
      cities,
      managed_cities: managedCities,
      users,
      operations,
      regions,
      provider_health: providerHealthResult.results,
      special_requests: specialRequestsResult.results,
    });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/admin/dispatch-operation"
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const raw = await parseJson(request);
    if (!raw || typeof raw !== "object") {
      return jsonResponse({ ok: false, error: "JSON object required." }, 400);
    }
    const op = String((raw as { operation?: unknown }).operation ?? "").trim();
    const allowed: ManualOperationType[] = [
      "fetch_all",
      "fetch_cities",
      "fetch_special",
      "discover_pending",
      "discover_all",
    ];
    if (!allowed.includes(op as ManualOperationType)) {
      return jsonResponse({ ok: false, error: "Unsupported operation: " + op }, 400);
    }
    const result = await dispatchManualOperation(
      env,
      op as ManualOperationType,
      env.ADMIN_TELEGRAM_USER_ID?.trim() || "dashboard",
    );
    return jsonResponse({ ok: true, ...result });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/admin/special-request-sharing"
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const raw = await parseJson(request);
    if (!raw || typeof raw !== "object") {
      return jsonResponse({ ok: false, error: "JSON object required." }, 400);
    }
    const body = raw as Record<string, unknown>;
    const requestId = String(body.request_id ?? "").trim();
    if (!/^[a-f0-9]{32}$/i.test(requestId)) {
      return jsonResponse({ ok: false, error: "Invalid request_id." }, 400);
    }
    const enabled = body.share_region_anonymously === true;
    const updated = await setSpecialRequestAnonymousSharing(env.DB, requestId, enabled);
    if (!updated) {
      return jsonResponse({ ok: false, error: "Request not found." }, 404);
    }
    return jsonResponse({
      ok: true,
      request_id: requestId,
      share_region_anonymously: enabled,
    });
  }

  if (request.method === "GET" && url.pathname === "/health") {
    await refreshRuntimeCities(env);
    const [statuses, managed] = await Promise.all([
      listSyncStatuses(env.DB),
      listManagedCities(env.DB),
    ]);
    return jsonResponse({
      ok: true,
      service: "bbs-bargh-bot",
      now: new Date().toISOString(),
      cities: statuses,
      managed_cities: managed,
    });
  }

  if (
    request.method === "GET" &&
    (url.pathname === "/fetch-config" || url.pathname === "/admin/fetch-config")
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const [managed, pendingDiscovery] = await Promise.all([
      listManagedCities(env.DB),
      listPendingDiscoveryCities(env.DB),
    ]);
    return jsonResponse({
      ok: true,
      cities: managed
        .filter((city) => city.is_active === 1 && city.source_city_ids.length > 0)
        .map((city) => ({
          key: city.key,
          label: city.label,
          source_city_ids: city.source_city_ids,
          pgds: "",
        })),
      pending_discovery: pendingDiscovery,
    });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/admin/city-discovery-result"
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const raw = await parseJson(request);
    if (!raw || typeof raw !== "object") {
      return jsonResponse({ ok: false, error: "JSON object required." }, 400);
    }
    const body = raw as Record<string, unknown>;
    const cityKey = String(body.city_key ?? "").trim();
    const cityLabel = String(body.city_label ?? "").trim();
    const errorText = String(body.error ?? "").trim().slice(0, 1000);
    const ids = parsePositiveIds(body.source_city_ids);
    if (!cityKey || !cityLabel || (!errorText && ids.length === 0)) {
      return jsonResponse({ ok: false, error: "Invalid discovery result." }, 400);
    }
    const proposal = await createCitySourceProposal(
      env.DB,
      cityKey,
      cityLabel,
      ids,
      errorText,
    );
    await notifyAdminDiscoveryProposal(env, proposal);
    return jsonResponse({ ok: true, proposal_id: proposal.proposal_id });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/admin/city-discovery-bulk-result"
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const raw = await parseJson(request);
    if (!raw || typeof raw !== "object") {
      return jsonResponse({ ok: false, error: "JSON object required." }, 400);
    }
    const cities = (raw as { cities?: unknown }).cities;
    if (!Array.isArray(cities) || cities.length === 0 || cities.length > 200) {
      return jsonResponse({ ok: false, error: "cities must be a non-empty array." }, 400);
    }
    const normalized = cities.map((item) => {
      const row = item && typeof item === "object" ? item as Record<string, unknown> : {};
      return {
        label: String(row.label ?? "").trim(),
        source_city_ids: parsePositiveIds(row.source_city_ids),
        error: String(row.error ?? "").trim().slice(0, 900),
      };
    });
    const batch = await createBulkDiscoveryBatch(env.DB, normalized);
    await notifyAdminBulkDiscovery(env, batch);
    return jsonResponse({ ok: true, batch_id: batch.batch_id });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/admin/manual-operation-started"
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) {
      return unauthorized();
    }

    const raw = await parseJson(request);

    if (!raw || typeof raw !== "object") {
      return jsonResponse(
        { ok: false, error: "JSON object required." },
        400,
      );
    }

    const body = raw as Record<string, unknown>;
    const operationId = String(
      body.operation_id ?? "",
    ).trim();
    const runUrl = String(
      body.run_url ?? "",
    ).trim().slice(0, 1000);

    if (!/^[a-f0-9]{32}$/i.test(operationId)) {
      return jsonResponse(
        {
          ok: false,
          error: "operation_id is invalid.",
        },
        400,
      );
    }

    const operation = await markManualOperationStarted(
      env.DB,
      operationId,
      runUrl,
    );

    if (!operation) {
      return jsonResponse(
        {
          ok: false,
          error: "Operation was not found.",
        },
        404,
      );
    }

    await notifyAdminManualOperationStarted(
      env,
      operation,
    );

    return jsonResponse({
      ok: true,
      operation,
    });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/admin/manual-operation-result"
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const raw = await parseJson(request);
    if (!raw || typeof raw !== "object") {
      return jsonResponse({ ok: false, error: "JSON object required." }, 400);
    }
    const body = raw as Record<string, unknown>;
    const operationId = String(body.operation_id ?? "").trim();
    const ok = body.ok === true;
    const errorText = String(body.error ?? "").trim().slice(0, 1000);
    if (!/^[a-f0-9]{32}$/i.test(operationId)) {
      return jsonResponse({ ok: false, error: "operation_id is invalid." }, 400);
    }
    const operation = await completeManualOperation(
      env.DB,
      operationId,
      ok ? "completed" : "failed",
      errorText,
    );

    await notifyAdminManualOperationResult(
      env,
      operation,
      ok,
      errorText,
    );

    return jsonResponse({
      ok: true,
      operation,
    });
  }

  if (request.method === "GET" && url.pathname === "/special/fetch-config") {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    return jsonResponse({
      ok: true,
      provider: "bargheman",
      targets: await listSpecialFetchTargets(env),
    });
  }

  if (request.method === "POST" && url.pathname === "/special/sync") {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const payload = await parseJson(request);
    const result = await synchronizeSpecialOutages(env, payload);
    const notifications = await notifySpecialOutageChanges(env, result.changed);
    return jsonResponse({
      ok: true,
      processed: result.processed,
      errors: result.errors,
      notifications,
    });
  }

  if (request.method === "POST" && url.pathname === "/special/provider-health") {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const payload = await parseJson(request);
    const health = await updateProviderHealth(env.DB, payload);
    await notifyAdminProviderHealth(env, health);
    return jsonResponse({ ok: true, health });
  }

  if (
    request.method === "POST" &&
    url.pathname === "/admin/parsyar-power-sync"
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    await refreshRuntimeCities(env);

    try {
      const parsyarPower =
        await syncParsyarPowerOutage(
          env,
          null,
          { force: true },
        );

      return jsonResponse({
        ok: true,
        parsyar_power:
          parsyarPower,
      });
    } catch (error) {
      console.error(
        "[parsyar.power] admin sync failed",
        error,
      );

      return jsonResponse(
        {
          ok: false,
          error:
            "PARSYAR_POWER_SYNC_FAILED",
        },
        500,
      );
    }
  }

  if (request.method === "POST" && url.pathname === "/sync") {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    await refreshRuntimeCities(env);
    const payload = await parseJson(request);
    const syncResult =
      await synchronizeSnapshots(
        env,
        payload,
      );

    let parsyarPower:
      Record<string, unknown>;

    try {
      parsyarPower =
        await syncParsyarPowerOutage(
          env,
          payload,
        );
    } catch (error) {
      console.error(
        "[parsyar.power] automatic sync failed",
        error,
      );

      parsyarPower = {
        ok: false,
        error:
          "PARSYAR_POWER_SYNC_FAILED",
      };
    }

    return jsonResponse({
      ...syncResult,
      parsyar_power:
        parsyarPower,
    });
  }

  if (request.method === "POST" && url.pathname === "/telegram") {
    const suppliedSecret = request.headers.get(
      "x-telegram-bot-api-secret-token",
    );
    if (suppliedSecret !== env.TELEGRAM_WEBHOOK_SECRET) return unauthorized();
    await refreshRuntimeCities(env);
    const update = (await parseJson(request)) as TelegramUpdate;
    await handleTelegramUpdate(env, update);
    return jsonResponse({ ok: true });
  }

  if (request.method === "POST" && url.pathname === "/admin/set-webhook") {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const webhookUrl = `${url.origin}/telegram`;
    const result = await setTelegramWebhook(env, webhookUrl);
    return jsonResponse({ ok: true, webhook_url: webhookUrl, result });
  }

  if (request.method === "GET" && url.pathname === "/admin/webhook-info") {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    return jsonResponse({ ok: true, result: await getTelegramWebhookInfo(env) });
  }

  if (request.method === "POST" && url.pathname === "/admin/revoke-user") {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    const rawBody = await parseJson(request);
    if (!rawBody || typeof rawBody !== "object") {
      return jsonResponse({ ok: false, error: "JSON object required." }, 400);
    }
    const candidate = (rawBody as { telegram_user_id?: unknown }).telegram_user_id;
    if (typeof candidate !== "string" && typeof candidate !== "number") {
      return jsonResponse({ ok: false, error: "telegram_user_id is required." }, 400);
    }
    const telegramUserId = String(candidate).trim();
    if (!/^\d+$/.test(telegramUserId)) {
      return jsonResponse({ ok: false, error: "telegram_user_id must contain digits only." }, 400);
    }
    const revoked = await revokeTelegramUser(env.DB, telegramUserId);
    return jsonResponse({ ok: true, telegram_user_id: telegramUserId, revoked });
  }

  if (
    request.method === "GET" &&
    url.pathname === "/admin/outage-number-analysis"
  ) {
    if (!hasBearerSecret(request, env.SYNC_SECRET)) return unauthorized();
    await refreshRuntimeCities(env);
    const cityKey = (url.searchParams.get("city") ?? "").trim();
    if (cityKey && !cityByKey(cityKey)) {
      return jsonResponse({ ok: false, error: `Unsupported city: ${cityKey}` }, 400);
    }
    const limit = parseAnalysisLimit(url.searchParams.get("limit"));
    const analysis = await getOutageNumberAnalysis(env.DB, cityKey, limit);
    return jsonResponse({ ok: true, ...analysis });
  }

  return jsonResponse({ ok: false, error: "Not found" }, 404);
}

const STALE_SYNC_THRESHOLD_MS = 6 * 60 * 60 * 1000;

async function checkAndNotifyStaleSync(env: Env): Promise<{
  stale: boolean;
  hoursSinceLastSync: number | null;
  notified: boolean;
}> {
  const statuses = await listSyncStatuses(env.DB);
  if (statuses.length === 0) {
    return { stale: false, hoursSinceLastSync: null, notified: false };
  }

  let latestMs = 0;
  for (const status of statuses) {
    const parsed = Date.parse(status.updated_at || status.fetched_at || "");
    if (Number.isFinite(parsed) && parsed > latestMs) {
      latestMs = parsed;
    }
  }

  if (!latestMs) {
    return { stale: false, hoursSinceLastSync: null, notified: false };
  }

  const ageMs = Date.now() - latestMs;
  const hoursSinceLastSync = Math.floor(ageMs / (60 * 60 * 1000));
  const nowIso = new Date().toISOString();

  if (ageMs < STALE_SYNC_THRESHOLD_MS) {
    await updateProviderHealth(env.DB, {
      provider_key: "maztozi_sync",
      status: "ok",
      detail: "همگام‌سازی مازتوزی فعال است.",
      checked_at: nowIso,
    });
    return { stale: false, hoursSinceLastSync, notified: false };
  }

  const detail =
    `بیش از ${hoursSinceLastSync} ساعت از آخرین همگام‌سازی موفق مازتوزی گذشته است ` +
    `(آخرین: ${new Date(latestMs).toISOString()}).`;

  const health = await updateProviderHealth(env.DB, {
    provider_key: "maztozi_sync",
    status: "stale",
    detail,
    checked_at: nowIso,
  });

  const adminId = env.ADMIN_TELEGRAM_USER_ID?.trim() ?? "";
  if (!adminId || !health.should_notify_admin) {
    return { stale: true, hoursSinceLastSync, notified: false };
  }

  await callTelegram(env, "sendMessage", {
    chat_id: adminId,
    text: [
      "🚨 <b>هشدار توقف همگام‌سازی خاموشی‌ها</b>",
      "",
      `⏱ آخرین همگام‌سازی موفق: <b>${hoursSinceLastSync} ساعت پیش</b>`,
      `🕒 زمان (UTC): <code>${escapeHtml(new Date(latestMs).toISOString())}</code>`,
      "",
      "لطفاً وضعیت Runner ویندوز، اینترنت و فعال بودن Workflowها در GitHub Actions را بررسی کنید.",
    ].join("\n"),
    parse_mode: "HTML",
    disable_web_page_preview: true,
  });

  return { stale: true, hoursSinceLastSync, notified: true };
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await route(request, env);
    } catch (error) {
      console.error(error);
      const message = error instanceof Error ? error.message : "Unknown error";
      return jsonResponse({ ok: false, error: message }, 500);
    }
  },

  async scheduled(
    controller: ScheduledControllerLike,
    env: Env,
    ctx: ExecutionContextLike,
  ): Promise<void> {
    await refreshRuntimeCities(env);
    if (controller.cron === "20 0 1 * *") {
      ctx.waitUntil(
        runDatabaseMaintenance(env.DB).then((result) => {
          console.log("Monthly database maintenance completed", result);
        }),
      );
      return;
    }

    if (controller.cron === "0 */3 * * *") {
      ctx.waitUntil(
        Promise.all([
          runScheduledCityNotifications(env),
          checkAndNotifyStaleSync(env),
        ]).then(([cityNotifications, staleSync]) => {
          console.log("Three-hour city notification cycle completed", {
            cityNotifications,
            staleSync,
          });
        }),
      );
      return;
    }

    ctx.waitUntil(
      Promise.all([
        runScheduledPersonalReminders(env),
        runScheduledSpecialReminders(env),
        notifyAdminWaitingManualOperations(env),
      ]).then(([personal, special, waitingOperations]) => {
        console.log("Scheduled reminder checks completed", {
          personal,
          special,
          waitingOperations,
        });
      }),
    );
  },
};
