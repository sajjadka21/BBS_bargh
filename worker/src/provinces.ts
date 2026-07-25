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
