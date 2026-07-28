import type { D1Database } from "./types";

export interface ProvinceRecord {
  key: string;
  label: string;
  is_active: number;
  display_order: number;
}

export async function listProvinces(
  db: D1Database,
  activeOnly = false,
): Promise<ProvinceRecord[]> {
  const result = await db.prepare(
    "SELECT province_key, province_label, is_active, display_order " +
      "FROM provinces " +
      (activeOnly ? "WHERE is_active = 1 " : "") +
      "ORDER BY display_order, province_label",
  ).all<Record<string, unknown>>();

  return result.results.map((row) => ({
    key: String(row.province_key),
    label: String(row.province_label),
    is_active: Number(row.is_active ?? 0),
    display_order: Number(row.display_order ?? 0),
  }));
}

export async function listActiveProvinces(
  db: D1Database,
): Promise<ProvinceRecord[]> {
  return listProvinces(db, true);
}

export async function getProvince(
  db: D1Database,
  provinceKey: string,
): Promise<ProvinceRecord | null> {
  const key = provinceKey.trim();
  if (!key) return null;

  const row = await db.prepare(
    "SELECT province_key, province_label, is_active, display_order " +
      "FROM provinces WHERE province_key = ?",
  ).bind(key).first<Record<string, unknown>>();

  if (!row) return null;

  return {
    key: String(row.province_key),
    label: String(row.province_label),
    is_active: Number(row.is_active ?? 0),
    display_order: Number(row.display_order ?? 0),
  };
}

export async function saveProvince(
  db: D1Database,
  provinceKey: string,
  provinceLabel: string,
): Promise<ProvinceRecord> {
  const key = provinceKey.trim().toLowerCase();
  const label = provinceLabel.replace(/\s+/g, " ").trim();

  if (!/^[a-z][a-z0-9_-]{1,39}$/.test(key)) {
    throw new Error(
      "کلید استان باید بین ۲ تا ۴۰ نویسه باشد، با حرف انگلیسی شروع شود و فقط شامل حروف انگلیسی، عدد، خط تیره یا زیرخط باشد.",
    );
  }

  if (label.length < 2 || label.length > 50) {
    throw new Error(
      "نام استان باید بین ۲ تا ۵۰ نویسه باشد.",
    );
  }

  const duplicate = await db.prepare(
    "SELECT province_key, province_label FROM provinces " +
      "WHERE province_key = ? OR province_label = ? LIMIT 1",
  ).bind(key, label).first<Record<string, unknown>>();

  if (duplicate) {
    if (String(duplicate.province_key) === key) {
      throw new Error(
        "این کلید استان قبلاً ثبت شده است.",
      );
    }

    throw new Error(
      "استانی با این نام قبلاً ثبت شده است.",
    );
  }

  const now = new Date().toISOString();

  await db.prepare(
    "INSERT INTO provinces " +
      "(province_key, province_label, is_active, display_order, created_at, updated_at) " +
      "VALUES (?, ?, 1, " +
      "(SELECT COALESCE(MAX(display_order), 0) + 10 FROM provinces), ?, ?)",
  ).bind(
    key,
    label,
    now,
    now,
  ).run();

  const saved = await getProvince(db, key);

  if (!saved) {
    throw new Error(
      "استان ذخیره شد اما بازیابی آن ناموفق بود.",
    );
  }

  return saved;
}
