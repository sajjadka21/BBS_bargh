import {
  getCitySyncStatus,
  listCityOutagesForIdentity,
} from "./database";
import { normalizePersianText } from "./persian";
import type {
  Env,
  OutageRow,
} from "./types";

const DEFAULT_PARSYAR_POWER_ENDPOINT =
  "https://parsyar.sajjad-kazemi-edu.workers.dev/api/integrations/power-outage";

type MatchMode =
  | "address_keyword"
  | "outage_number";

type PowerRange = {
  from: string;
  to: string;
};

type PowerSyncOptions = {
  force?: boolean;
};

function envFlag(
  value: string | undefined,
  fallback: boolean,
) {
  const normalized =
    value?.trim().toLowerCase();

  if (!normalized) {
    return fallback;
  }

  if (
    ["1", "true", "yes", "on"]
      .includes(normalized)
  ) {
    return true;
  }

  if (
    ["0", "false", "no", "off"]
      .includes(normalized)
  ) {
    return false;
  }

  return fallback;
}

function normalizeDigits(value: string) {
  return value
    .replace(/[۰-۹]/g, (digit) =>
      String(
        "۰۱۲۳۴۵۶۷۸۹".indexOf(digit),
      ),
    )
    .replace(/[٠-٩]/g, (digit) =>
      String(
        "٠١٢٣٤٥٦٧٨٩".indexOf(digit),
      ),
    );
}

function normalizeJalaliDate(
  value: string,
) {
  const match =
    normalizeDigits(value.trim())
      .match(
        /^(\d{3,4})\/(\d{1,2})\/(\d{1,2})$/,
      );

  if (!match) {
    return null;
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);

  if (
    !Number.isInteger(year) ||
    year < 1 ||
    year > 9999 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return null;
  }

  return (
    String(year).padStart(4, "0") +
    "/" +
    String(month).padStart(2, "0") +
    "/" +
    String(day).padStart(2, "0")
  );
}

function currentJalaliDate() {
  const parts =
    new Intl.DateTimeFormat(
      "en-US-u-ca-persian-nu-latn",
      {
        timeZone: "Asia/Tehran",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      },
    ).formatToParts(new Date());

  const values =
    new Map(
      parts.map((part) => [
        part.type,
        part.value,
      ]),
    );

  return normalizeJalaliDate(
    [
      values.get("year") ?? "",
      values.get("month") ?? "",
      values.get("day") ?? "",
    ].join("/"),
  );
}

function normalizeTime(value: string) {
  const match =
    normalizeDigits(value.trim())
      .match(/^(\d{1,2}):(\d{1,2})$/);

  if (!match) {
    return null;
  }

  const hour = Number(match[1]);
  const minute = Number(match[2]);

  if (
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59
  ) {
    return null;
  }

  return (
    String(hour).padStart(2, "0") +
    ":" +
    String(minute).padStart(2, "0")
  );
}

function timeMinutes(value: string) {
  const parts =
    value.split(":");

  const hour =
    Number(parts[0] ?? "0");
  const minute =
    Number(parts[1] ?? "0");

  return hour * 60 + minute;
}

function parseStoredStringArray(
  value: string,
) {
  try {
    const parsed =
      JSON.parse(value || "[]") as unknown;

    if (!Array.isArray(parsed)) {
      return [];
    }

    return parsed
      .filter(
        (item): item is string | number =>
          typeof item === "string" ||
          typeof item === "number",
      )
      .map((item) =>
        normalizeDigits(
          String(item).trim(),
        ),
      )
      .filter(Boolean);
  } catch {
    return [];
  }
}

function matchMode(
  value: string | undefined,
): MatchMode | null {
  const normalized =
    value?.trim().toLowerCase();

  if (
    normalized === "address_keyword" ||
    normalized === "outage_number"
  ) {
    return normalized;
  }

  return null;
}

function rowMatches(
  row: OutageRow,
  mode: MatchMode,
  rawValue: string,
) {
  if (mode === "address_keyword") {
    const needle =
      normalizePersianText(rawValue);

    if (!needle) {
      return false;
    }

    return normalizePersianText(
      row.address,
    ).includes(needle);
  }

  const needle =
    normalizeDigits(rawValue.trim());

  if (!needle) {
    return false;
  }

  return parseStoredStringArray(
    row.outage_numbers,
  ).includes(needle);
}

function payloadContainsCity(
  payload: unknown,
  cityKey: string,
) {
  if (
    !payload ||
    typeof payload !== "object" ||
    Array.isArray(payload)
  ) {
    return false;
  }

  const cities =
    (payload as {
      cities?: unknown;
    }).cities;

  if (!Array.isArray(cities)) {
    return false;
  }

  return cities.some((rawCity) => {
    if (
      !rawCity ||
      typeof rawCity !== "object" ||
      Array.isArray(rawCity)
    ) {
      return false;
    }

    return String(
      (rawCity as {
        city_key?: unknown;
      }).city_key ?? "",
    ).trim() === cityKey;
  });
}

function canonicalRanges(
  rows: OutageRow[],
): PowerRange[] {
  const unique =
    new Map<string, PowerRange>();

  for (const row of rows) {
    const from =
      normalizeTime(row.from_time);
    const to =
      normalizeTime(row.to_time);

    if (
      !from ||
      !to ||
      timeMinutes(from) >=
        timeMinutes(to)
    ) {
      continue;
    }

    unique.set(
      from + "-" + to,
      { from, to },
    );
  }

  return [...unique.values()]
    .sort(
      (left, right) =>
        timeMinutes(left.from) -
          timeMinutes(right.from) ||
        timeMinutes(left.to) -
          timeMinutes(right.to),
    );
}

async function sha256Hex(
  value: string,
) {
  const digest =
    await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(value),
    );

  return [...new Uint8Array(digest)]
    .map((byte) =>
      byte
        .toString(16)
        .padStart(2, "0"),
    )
    .join("");
}

async function readUpstreamJson(
  response: Response,
) {
  const text =
    await response.text();

  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return {
      raw:
        text.slice(0, 1000),
    };
  }
}

export async function syncParsyarPowerOutage(
  env: Env,
  syncPayload: unknown,
  options: PowerSyncOptions = {},
): Promise<Record<string, unknown>> {
  const enabled =
    envFlag(
      env.PARSYAR_POWER_ENABLED,
      false,
    );

  const dryRun =
    envFlag(
      env.PARSYAR_POWER_DRY_RUN,
      true,
    );

  if (!enabled) {
    return {
      ok: true,
      enabled: false,
      dry_run: dryRun,
      skipped: "disabled",
    };
  }

  const secret =
    env.PARSYAR_POWER_SECRET
      ?.trim() ?? "";
  const cityKey =
    env.PARSYAR_POWER_CITY_KEY
      ?.trim() ?? "";
  const mode =
    matchMode(
      env.PARSYAR_POWER_MATCH_MODE,
    );
  const matchValue =
    env.PARSYAR_POWER_MATCH_VALUE
      ?.trim() ?? "";
  const endpoint =
    env.PARSYAR_POWER_ENDPOINT
      ?.trim() ||
    DEFAULT_PARSYAR_POWER_ENDPOINT;

  if (
    secret.length < 32 ||
    !cityKey ||
    !mode ||
    !matchValue
  ) {
    return {
      ok: false,
      enabled: true,
      dry_run: dryRun,
      error:
        "PARSYAR_POWER_CONFIG_INCOMPLETE",
    };
  }

  if (
    !options.force &&
    !payloadContainsCity(
      syncPayload,
      cityKey,
    )
  ) {
    return {
      ok: true,
      enabled: true,
      dry_run: dryRun,
      skipped:
        "configured_city_not_in_sync",
      city_key: cityKey,
      match_mode: mode,
    };
  }

  const status =
    await getCitySyncStatus(
      env.DB,
      cityKey,
    );

  const activeDate =
    normalizeJalaliDate(
      status?.active_date ?? "",
    );

  if (!activeDate) {
    return {
      ok: true,
      enabled: true,
      dry_run: dryRun,
      skipped:
        "no_active_snapshot",
      city_key: cityKey,
      match_mode: mode,
    };
  }

  const today =
    currentJalaliDate();

  if (
    today &&
    activeDate < today
  ) {
    return {
      ok: true,
      enabled: true,
      dry_run: dryRun,
      skipped:
        "active_snapshot_expired",
      city_key: cityKey,
      active_date: activeDate,
      match_mode: mode,
    };
  }

  const rows =
    (await listCityOutagesForIdentity(
      env.DB,
      cityKey,
    ))
      .filter(
        (row) =>
          normalizeJalaliDate(
            row.outage_date,
          ) === activeDate,
      )
      .filter((row) =>
        rowMatches(
          row,
          mode,
          matchValue,
        ),
      );

  const ranges =
    canonicalRanges(rows);

  if (ranges.length === 0) {
    return {
      ok: true,
      enabled: true,
      dry_run: dryRun,
      skipped:
        "no_matching_ranges",
      city_key: cityKey,
      active_date: activeDate,
      match_mode: mode,
      matched_rows:
        rows.length,
    };
  }

  if (ranges.length > 2) {
    return {
      ok: false,
      enabled: true,
      dry_run: dryRun,
      error:
        "PARSYAR_POWER_TOO_MANY_RANGES",
      city_key: cityKey,
      active_date: activeDate,
      match_mode: mode,
      matched_rows:
        rows.length,
      range_count:
        ranges.length,
    };
  }

  const firstRange =
    ranges[0] ?? null;
  const secondRange =
    ranges[1] ?? null;

  if (
    firstRange &&
    secondRange &&
    timeMinutes(firstRange.to) >
      timeMinutes(secondRange.from)
  ) {
    return {
      ok: false,
      enabled: true,
      dry_run: dryRun,
      error:
        "PARSYAR_POWER_OVERLAPPING_RANGES",
      city_key: cityKey,
      active_date: activeDate,
      match_mode: mode,
      ranges,
    };
  }

  const eventKey =
    await sha256Hex(
      [
        "bbs-parsyar-power-v1",
        cityKey,
        mode,
        normalizePersianText(
          matchValue,
        ),
        activeDate,
        ...ranges.map(
          (range) =>
            range.from + "-" +
            range.to,
        ),
      ].join("\u001f"),
    );

  const response =
    await fetch(
      endpoint,
      {
        method: "POST",
        headers: {
          authorization:
            "Bearer " + secret,
          "content-type":
            "application/json; charset=utf-8",
          accept:
            "application/json",
        },
        body: JSON.stringify({
          eventKey,
          date:
            activeDate,
          ranges,
          dryRun,
        }),
      },
    );

  const upstream =
    await readUpstreamJson(
      response,
    );

  if (!response.ok) {
    console.error(
      "[parsyar.power] upstream rejected",
      {
        httpStatus:
          response.status,
        cityKey,
        activeDate,
        matchMode:
          mode,
        eventKey,
      },
    );

    return {
      ok: false,
      enabled: true,
      dry_run: dryRun,
      error:
        "PARSYAR_POWER_UPSTREAM_REJECTED",
      http_status:
        response.status,
      city_key: cityKey,
      active_date: activeDate,
      match_mode: mode,
      matched_rows:
        rows.length,
      ranges,
      event_key:
        eventKey,
      upstream,
    };
  }

  return {
    ok: true,
    enabled: true,
    dry_run: dryRun,
    city_key: cityKey,
    active_date: activeDate,
    match_mode: mode,
    matched_rows:
      rows.length,
    ranges,
    event_key:
      eventKey,
    upstream,
  };
}
