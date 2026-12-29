export function renderAdminDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>داشبورد مدیریت BBS Bargh</title>
<style>
  :root {
    --bg: #0f172a;
    --card: #1e293b;
    --border: #334155;
    --text: #f1f5f9;
    --muted: #94a3b8;
    --accent: #38bdf8;
    --ok: #22c55e;
    --warn: #f59e0b;
    --err: #ef4444;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    font-family: Tahoma, "Segoe UI", system-ui, sans-serif;
    background: var(--bg);
    color: var(--text);
    line-height: 1.5;
  }
  header {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 16px 24px;
    background: var(--card);
    border-bottom: 1px solid var(--border);
  }
  header h1 { margin: 0; font-size: 18px; }
  .auth-box { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
  input, button {
    font-family: inherit;
    font-size: 13px;
    border-radius: 8px;
    border: 1px solid var(--border);
    padding: 8px 12px;
    background: var(--bg);
    color: var(--text);
  }
  button {
    cursor: pointer;
    background: #0284c7;
    border-color: #0284c7;
    font-weight: 600;
  }
  button.secondary { background: transparent; border-color: var(--border); }
  button.warn { background: #b45309; border-color: #b45309; }
  button:disabled { opacity: 0.5; cursor: not-allowed; }
  main { max-width: 1280px; margin: 0 auto; padding: 20px; }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
    gap: 12px;
    margin-bottom: 20px;
  }
  .card {
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 12px;
    padding: 14px 16px;
  }
  .stat-label { font-size: 12px; color: var(--muted); }
  .stat-val { font-size: 24px; font-weight: 700; margin-top: 4px; }
  .tabs { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  .tab { background: var(--card); border: 1px solid var(--border); color: var(--text); }
  .tab.active { background: #0284c7; border-color: #0284c7; }
  .actions { display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th, td {
    text-align: right;
    padding: 10px 8px;
    border-bottom: 1px solid var(--border);
    vertical-align: top;
  }
  th { color: var(--muted); font-weight: 600; }
  .table-wrap { overflow-x: auto; }
  .badge {
    display: inline-block;
    padding: 2px 8px;
    border-radius: 999px;
    font-size: 11px;
    font-weight: 600;
  }
  .b-ok { background: rgba(34,197,94,.2); color: #86efac; }
  .b-warn { background: rgba(245,158,11,.2); color: #fcd34d; }
  .b-err { background: rgba(239,68,68,.2); color: #fca5a5; }
  .msg {
    margin-bottom: 16px;
    padding: 10px 14px;
    border-radius: 8px;
    background: var(--card);
    border: 1px solid var(--border);
    display: none;
  }
  .muted { color: var(--muted); font-size: 12px; }
  code { direction: ltr; unicode-bidi: embed; font-size: 12px; color: var(--accent); }
  .hidden { display: none; }
</style>
</head>
<body>
<header>
  <h1>⚡ داشبورد مدیریت BBS Bargh</h1>
  <div class="auth-box">
    <input id="secretInput" type="password" placeholder="SYNC_SECRET را وارد کنید" />
    <button onclick="saveSecret()">اتصال</button>
    <button class="secondary" onclick="loadOverview()">بروزرسانی</button>
    <button class="secondary" onclick="logout()">خروج</button>
  </div>
</header>
<main>
  <div id="msgBox" class="msg"></div>
  <div id="emptyState" class="card">
    برای مشاهده وضعیت، لاگ‌ها، کاربران، مناطق و کنترل عملیات، مقدار <code>SYNC_SECRET</code> را در کادر بالا وارد کرده و روی «اتصال» بزنید.
  </div>

  <div id="app" class="hidden">
    <div id="statsGrid" class="grid"></div>

    <div class="card" style="margin-bottom:16px">
      <div style="font-weight:600;margin-bottom:8px">اجرای سریع عملیات</div>
      <div class="actions">
        <button onclick="dispatchOp('fetch_all')">🔄 بروزرسانی همه</button>
        <button class="secondary" onclick="dispatchOp('fetch_cities')">🏙 فقط مازتوزی</button>
        <button class="secondary" onclick="dispatchOp('fetch_special')">🧾 فقط برق‌من</button>
        <button class="secondary" onclick="dispatchOp('discover_all')">🔎 کشف شهرهای جدید</button>
        <button class="warn" onclick="syncParsyar()">⚡ تست همگام‌سازی Parsyar</button>
      </div>
    </div>

    <div class="tabs">
      <button class="tab active" data-tab="cities" onclick="switchTab('cities')">شهرها و وضعیت</button>
      <button class="tab" data-tab="health" onclick="switchTab('health')">سلامت منابع و JWT</button>
      <button class="tab" data-tab="ops" onclick="switchTab('ops')">لاگ عملیات</button>
      <button class="tab" data-tab="bills" onclick="switchTab('bills')">قبض‌ها و اشتراک ناشناس</button>
      <button class="tab" data-tab="regions" onclick="switchTab('regions')">کاتالوگ مناطق</button>
      <button class="tab" data-tab="users" onclick="switchTab('users')">کاربران</button>
    </div>

    <div id="panel-cities" class="card table-wrap"></div>
    <div id="panel-health" class="card table-wrap hidden"></div>
    <div id="panel-ops" class="card table-wrap hidden"></div>
    <div id="panel-bills" class="card table-wrap hidden"></div>
    <div id="panel-regions" class="card table-wrap hidden"></div>
    <div id="panel-users" class="card table-wrap hidden"></div>
  </div>
</main>
<script>
const KEY = "bbs_bargh_admin_secret";
let data = null;

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function showMsg(text, isErr = false) {
  const box = document.getElementById("msgBox");
  box.style.display = "block";
  box.style.borderColor = isErr ? "#ef4444" : "#22c55e";
  box.textContent = text;
}

function getSecret() { return sessionStorage.getItem(KEY) || ""; }

function saveSecret() {
  const val = document.getElementById("secretInput").value.trim();
  if (!val) return showMsg("لطفاً SYNC_SECRET را وارد کنید.", true);
  sessionStorage.setItem(KEY, val);
  loadOverview();
}

function logout() {
  sessionStorage.removeItem(KEY);
  document.getElementById("secretInput").value = "";
  document.getElementById("app").classList.add("hidden");
  document.getElementById("emptyState").classList.remove("hidden");
}

function switchTab(name) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  ["cities", "health", "ops", "bills", "regions", "users"].forEach((t) => {
    document.getElementById("panel-" + t).classList.toggle("hidden", t !== name);
  });
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: {
      Authorization: "Bearer " + getSecret(),
      "Content-Type": "application/json; charset=utf-8",
      ...(options.headers || {}),
    },
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || "HTTP " + res.status);
  return json;
}

function statusBadge(s) {
  const v = String(s || "").toLowerCase();
  if (["ok", "active", "completed", "approved"].includes(v)) return '<span class="badge b-ok">' + esc(s) + '</span>';
  if (["queued", "running", "pending", "expiring", "observed"].includes(v)) return '<span class="badge b-warn">' + esc(s) + '</span>';
  return '<span class="badge b-err">' + esc(s || "—") + '</span>';
}

function daysLeft(iso) {
  if (!iso) return "—";
  const ms = Date.parse(iso) - Date.now();
  if (Number.isNaN(ms)) return "—";
  const days = Math.floor(ms / 86400000);
  if (days < 0) return '<span class="badge b-err">منقضی شده</span>';
  if (days <= 14) return '<span class="badge b-warn">' + days + ' روز مانده</span>';
  return '<span class="badge b-ok">' + days + ' روز مانده</span>';
}

async function loadOverview() {
  if (!getSecret()) return;
  try {
    data = await api("/admin/overview");
    document.getElementById("emptyState").classList.add("hidden");
    document.getElementById("app").classList.remove("hidden");
    renderAll();
    showMsg("اطلاعات بروزرسانی شد: " + new Date().toLocaleString("fa-IR"));
  } catch (err) {
    showMsg("خطا در دریافت اطلاعات: " + err.message, true);
  }
}

function renderAll() {
  const s = data.stats || {};
  document.getElementById("statsGrid").innerHTML = [
    ["شهرهای فعال", s.active_cities ?? data.cities.length],
    ["کل رکورد خاموشی", s.active_outages ?? 0],
    ["کاربران مجاز", s.authorized_users ?? 0],
    ["کل کاربران", s.total_users ?? 0],
    ["قبض‌های فعال", s.active_special_requests ?? 0],
    ["عملیات ۲۴ساعت اخیر", s.manual_operations_24h ?? 0],
  ].map(([k, v]) => '<div class="card"><div class="stat-label">' + esc(k) + '</div><div class="stat-val">' + esc(v) + '</div></div>').join("");

  const labelByKey = Object.fromEntries((data.managed_cities || []).map((m) => [m.key, m.label]));
  document.getElementById("panel-cities").innerHTML =
    "<table><thead><tr><th>شهر</th><th>کلید</th><th>تاریخ فعال</th><th>تعداد رکورد</th><th>آخرین تصمیم</th><th>آخرین بروزرسانی</th></tr></thead><tbody>" +
    (data.cities || []).map((c) =>
      "<tr><td>" + esc(labelByKey[c.city_key] || c.city_key) + "</td><td><code>" + esc(c.city_key) + "</code></td><td>" +
      esc(c.active_date) + "</td><td>" + esc(c.row_count) + "</td><td>" + esc(c.last_decision) + "</td><td class='muted'>" +
      esc(c.updated_at) + "</td></tr>"
    ).join("") + "</tbody></table>";

  document.getElementById("panel-health").innerHTML =
    "<table><thead><tr><th>منبع</th><th>وضعیت</th><th>جزئیات</th><th>انقضای توکن</th><th>آخرین بررسی</th></tr></thead><tbody>" +
    (data.provider_health || []).map((h) =>
      "<tr><td><code>" + esc(h.provider_key) + "</code></td><td>" + statusBadge(h.status) + "</td><td>" +
      esc(h.detail) + "</td><td>" + daysLeft(h.token_expires_at) + "</td><td class='muted'>" +
      esc(h.checked_at) + "</td></tr>"
    ).join("") + "</tbody></table>";

  document.getElementById("panel-ops").innerHTML =
    "<table><thead><tr><th>نوع عملیات</th><th>وضعیت</th><th>شناسه</th><th>خطا</th><th>زمان</th><th>لینک</th></tr></thead><tbody>" +
    (data.operations || []).map((o) =>
      "<tr><td><code>" + esc(o.operation_type) + "</code></td><td>" + statusBadge(o.status) + "</td><td><code>" +
      esc(String(o.operation_id || "").slice(0, 8)) + "</code></td><td class='muted'>" + esc(o.error_text || "") +
      "</td><td class='muted'>" + esc(o.updated_at) + "</td><td>" +
      (o.run_url ? '<a href="' + esc(o.run_url) + '" target="_blank" style="color:#38bdf8">مشاهده</a>' : "—") +
      "</td></tr>"
    ).join("") + "</tbody></table>";

  document.getElementById("panel-bills").innerHTML =
    "<table><thead><tr><th>برچسب</th><th>استان / شهرستان</th><th>۴ رقم آخر</th><th>وضعیت</th><th>آخرین Fetch</th><th>اشتراک ناشناس محله</th></tr></thead><tbody>" +
    (data.special_requests || []).map((b) =>
      "<tr><td>" + esc(b.request_label) + "</td><td>" + esc(b.province + " / " + b.county) +
      "</td><td><code>****" + esc(b.bill_id_last4) + "</code></td><td>" + statusBadge(b.last_fetch_status || b.status) +
      "</td><td class='muted'>" + esc(b.last_fetched_at || "—") + "</td><td>" +
      '<button class="' + (b.share_region_anonymously ? "" : "secondary") + '" data-id="' + esc(b.request_id) + '" data-next="' + (b.share_region_anonymously ? 0 : 1) + '" onclick="toggleShare(this.dataset.id, Number(this.dataset.next))">' +
      (b.share_region_anonymously ? "✅ فعال (لغو)" : "غیرفعال (فعال‌سازی)") + "</button></td></tr>"
    ).join("") + "</tbody></table>";

  document.getElementById("panel-regions").innerHTML =
    "<table><thead><tr><th>منطقه</th><th>استان / شهرستان</th><th>وضعیت</th><th>شهر متصل</th><th>تعداد قبض</th><th>تعداد خاموشی</th></tr></thead><tbody>" +
    (data.regions || []).map((r) =>
      "<tr><td>" + esc(r.source_region_label || r.region_key) + "</td><td>" + esc(r.province_label + " / " + r.county_label) +
      "</td><td>" + statusBadge(r.status) + "</td><td><code>" + esc(r.linked_city_key || "—") +
      "</code></td><td>" + esc(r.bill_count) + "</td><td>" + esc(r.outage_count) + "</td></tr>"
    ).join("") + "</tbody></table>";

  document.getElementById("panel-users").innerHTML =
    "<table><thead><tr><th>نام</th><th>یوزرنیم</th><th>شناسه</th><th>دسترسی</th><th>اعلان</th><th>شخصی‌سازی</th></tr></thead><tbody>" +
    (data.users || []).map((u) =>
      "<tr><td>" + esc(u.first_name || "") + " " + esc(u.last_name || "") + "</td><td>" +
      (u.username ? "@" + esc(u.username) : "—") + "</td><td><code>" + esc(u.telegram_user_id) +
      "</code></td><td>" + statusBadge(u.is_authorized ? "active" : "revoked") +
      "</td><td>" + (u.notifications_enabled ? "✅" : "⛔") +
      "</td><td>" + (u.personalization_enabled ? "✅" : "⛔") + "</td></tr>"
    ).join("") + "</tbody></table>";
}

async function dispatchOp(operation) {
  try {
    const res = await api("/admin/dispatch-operation", {
      method: "POST",
      body: JSON.stringify({ operation }),
    });
    showMsg("عملیات " + operation + " در صف GitHub قرار گرفت (شناسه: " + String(res.operationId || "").slice(0, 8) + ").");
    setTimeout(loadOverview, 1500);
  } catch (err) {
    showMsg("خطا در ارسال عملیات: " + err.message, true);
  }
}

async function toggleShare(requestId, enabled) {
  try {
    await api("/admin/special-request-sharing", {
      method: "POST",
      body: JSON.stringify({ request_id: requestId, share_region_anonymously: Boolean(enabled) }),
    });
    showMsg("وضعیت اشتراک‌گذاری ناشناس بروزرسانی شد.");
    loadOverview();
  } catch (err) {
    showMsg("خطا: " + err.message, true);
  }
}

async function syncParsyar() {
  try {
    const res = await api("/admin/parsyar-power-sync", { method: "POST" });
    showMsg("نتیجه Parsyar: " + JSON.stringify(res.parsyar_power));
  } catch (err) {
    showMsg("خطا در Parsyar: " + err.message, true);
  }
}

if (getSecret()) {
  document.getElementById("secretInput").value = getSecret();
  loadOverview();
}
</script>
</body>
</html>`;
}
