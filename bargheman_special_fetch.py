#!/usr/bin/env python3
"""Fetch approved special bill outages from Bargheman without a browser."""
from __future__ import annotations

import base64
import hashlib
import json
import os
import re
import sys
import time
from datetime import date, datetime, time as dt_time, timezone
from typing import Any, Iterable
from zoneinfo import ZoneInfo

import jdatetime
import requests

API_BASE = "https://uiapi2.saapa.ir"
GET_BILLS_PATH = "/api/ebills/GetBills"
ADD_BILL_PATH = "/api/ebills/AddBill"
POWER_BILL_PATH = "/api/ebills/GetPowerBillData"
PLANNED_PATH = "/api/ebills/PlannedBlackoutsReport"
TEHRAN = ZoneInfo("Asia/Tehran")
DIGIT_TRANSLATION = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
PLACEHOLDER_RE = re.compile(r"\{\{bill:(/[^}]+)\}\}")
BILL_KEY_RE = re.compile(r"(?:bill|شناسه.?قبض|قبض|شناسه)", re.IGNORECASE)

ADDRESS_ALIASES = {
    "address", "outageaddress", "blackoutaddress", "location", "locationtitle",
    "addressdesc", "addressdescription", "آدرس", "نشانی", "محلخاموشی",
}
DATE_ALIASES = {
    "date", "outagedate", "blackoutdate", "planneddate", "startdate",
    "تاریخ", "تاریخخاموشی", "روزخاموشی",
}
START_ALIASES = {
    "from", "fromtime", "start", "starttime", "outagetime", "blackouttime",
    "زمان", "زمانخاموشی", "ساعتشروع", "ازساعت",
}
END_ALIASES = {
    "to", "totime", "end", "endtime", "finish", "finishtime",
    "ساعتپایان", "تاساعت",
}
DESCRIPTION_ALIASES = {
    "description", "reason", "reasonoutage", "status", "title", "message",
    "detail", "details", "توضیحات", "علت", "علتخاموشی", "شرح", "وضعیت",
}
ID_ALIASES = {
    "id", "outageid", "blackoutid", "eventid", "rowid", "کد", "شناسهخاموشی",
}

PROVINCE_ALIASES = {
    "province", "provincename", "provincetitle", "state", "statename",
    "ostan", "ostanname", "استان", "ناماستان",
}
COUNTY_ALIASES = {
    "county", "countyname", "countytitle", "city", "cityname", "citytitle",
    "town", "townname", "shahrestan", "shahrestanname", "شهرستان",
    "نامشهرستان", "شهر", "نامشهر",
}
REGION_ALIASES = {
    "region", "regionname", "regiontitle", "area", "areaname", "areatitle",
    "district", "districtname", "districttitle", "zone", "zonename",
    "zonetitle", "office", "officename", "affairs", "affairsname",
    "منطقه", "ناممنطقه", "ناحیه", "نامناحیه", "امور", "نامامور",
    "اداره", "ناماداره",
}


def required_env(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        raise RuntimeError(f"Missing required environment variable: {name}")
    return value


def worker_base_url() -> str:
    configured = required_env("WORKER_SYNC_URL").rstrip("/")
    for suffix in ("/sync", "/special/sync"):
        if configured.endswith(suffix):
            return configured[: -len(suffix)]
    return configured


def worker_headers() -> dict[str, str]:
    return {
        "Authorization": f"Bearer {required_env('WORKER_SYNC_SECRET')}",
        "Content-Type": "application/json; charset=UTF-8",
        "Accept": "application/json",
    }


def normalize_digits(value: object) -> str:
    return str(value).translate(DIGIT_TRANSLATION)


def normalize_bill_id(value: object) -> str:
    return re.sub(r"\D+", "", normalize_digits(value))


def clean_text(value: object) -> str:
    if value is None:
        return ""
    text = normalize_digits(value)
    text = text.replace("ي", "ی").replace("ك", "ک").replace("ـ", "")
    return " ".join(text.split()).strip()


def normalize_key(value: object) -> str:
    text = clean_text(value).lower()
    return re.sub(r"[^0-9a-zآ-ی]+", "", text)


def decode_jwt_exp(authorization: str) -> datetime | None:
    token = authorization.split(" ", 1)[-1]
    parts = token.split(".")
    if len(parts) != 3:
        return None
    try:
        segment = parts[1] + "=" * (-len(parts[1]) % 4)
        body = json.loads(base64.urlsafe_b64decode(segment).decode("utf-8"))
        exp = body.get("exp")
        if isinstance(exp, (int, float)):
            return datetime.fromtimestamp(exp, tz=timezone.utc)
    except Exception:
        return None
    return None


def walk_dicts(value: object) -> Iterable[dict[str, Any]]:
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from walk_dicts(child)
    elif isinstance(value, list):
        for child in value:
            yield from walk_dicts(child)


def pointer_unescape(value: str) -> str:
    return value.replace("~1", "/").replace("~0", "~")


def resolve_pointer(value: object, pointer: str) -> object:
    current = value
    if not pointer.startswith("/"):
        raise KeyError(pointer)
    for raw_part in pointer[1:].split("/"):
        part = pointer_unescape(raw_part)
        if isinstance(current, dict):
            current = current[part]
        elif isinstance(current, list):
            current = current[int(part)]
        else:
            raise KeyError(pointer)
    return current


def render_template(value: object, bill_record: dict[str, Any], bill_id: str) -> object:
    if isinstance(value, dict):
        return {key: render_template(child, bill_record, bill_id) for key, child in value.items()}
    if isinstance(value, list):
        return [render_template(child, bill_record, bill_id) for child in value]
    if value == "{{bill_id}}":
        return bill_id
    if isinstance(value, str):
        match = PLACEHOLDER_RE.fullmatch(value)
        if match:
            return resolve_pointer(bill_record, match.group(1))
    return value


def scalar_items(value: object) -> Iterable[tuple[str, object]]:
    if not isinstance(value, dict):
        return
    for key, child in value.items():
        if isinstance(child, dict):
            yield from scalar_items(child)
        elif not isinstance(child, list):
            yield str(key), child


def scalar_items_with_paths(
    value: object,
    prefix: str = "",
) -> Iterable[tuple[str, str, object]]:
    if not isinstance(value, dict):
        return
    for key, child in value.items():
        path = f"{prefix}/{key}" if prefix else f"/{key}"
        if isinstance(child, dict):
            yield from scalar_items_with_paths(child, path)
        elif isinstance(child, list):
            for index, item in enumerate(child[:20]):
                item_path = f"{path}/{index}"
                if isinstance(item, dict):
                    yield from scalar_items_with_paths(item, item_path)
                elif not isinstance(item, list):
                    yield item_path, str(key), item
        else:
            yield path, str(key), child


def provider_region_metadata(record: dict[str, Any]) -> dict[str, object]:
    values: dict[str, str] = {
        "province": "",
        "county": "",
        "region": "",
    }
    evidence: list[dict[str, str]] = []

    alias_groups = (
        ("province", PROVINCE_ALIASES),
        ("county", COUNTY_ALIASES),
        ("region", REGION_ALIASES),
    )

    for path, key, raw_value in scalar_items_with_paths(record):
        normalized_key = normalize_key(key)
        text = clean_text(raw_value)

        if not text or len(text) > 160:
            continue

        # Bargheman GetBills identifies the electricity distribution
        # company/region through co_code and co_code_title.
        if normalized_key == "cocodetitle":
            evidence.append({
                "field": "region",
                "key": key[:80],
                "path": path[:220],
                "value": text[:160],
            })
            if not values["region"]:
                values["region"] = text[:80]
            continue

        if normalized_key == "cocode":
            evidence.append({
                "field": "region_code",
                "key": key[:80],
                "path": path[:220],
                "value": text[:160],
            })
            continue

        if normalized_key.endswith(("id", "code", "key")) or text.isdigit():
            continue

        for field, aliases in alias_groups:
            matched = normalized_key in aliases or any(
                len(alias) >= 5 and alias in normalized_key
                for alias in aliases
            )

            if not matched:
                continue

            evidence.append({
                "field": field,
                "key": key[:80],
                "path": path[:220],
                "value": text[:160],
            })

            if not values[field]:
                values[field] = text[:80]

            break

    return {
        "province": values["province"],
        "county": values["county"],
        "region": values["region"],
        "source": "get_bills",
        "evidence": evidence[:20],
    }


def first_scalar_for_keys(
    value: object,
    aliases: set[str],
) -> tuple[str, str, object] | None:
    for path, key, raw_value in scalar_items_with_paths(value):
        if normalize_key(key) in aliases:
            return path, key, raw_value
    return None


def suggested_province_from_company(value: object) -> str:
    label = clean_text(value)
    if not label:
        return ""

    normalized = label
    normalized = re.sub(
        r"^(?:شرکت\s+)?(?:توزیع\s+)?(?:نیروی\s+)?برق\s+",
        "",
        normalized,
    ).strip()
    normalized = re.sub(r"^استان\s+", "", normalized).strip()

    aliases = {
        "تهران بزرگ": "تهران",
        "تهران بزرگ استان تهران": "تهران",
        "مرکزی": "مرکزی",
    }
    if normalized in aliases:
        return aliases[normalized]

    normalized = re.sub(r"\s+بزرگ$", "", normalized).strip()
    return normalized[:80]


def provider_location_metadata(
    bill_record: dict[str, Any],
    power_body: object,
) -> dict[str, object]:
    fallback = provider_region_metadata(bill_record)

    company_item = first_scalar_for_keys(
        power_body,
        {"companyname", "cocodetitle"},
    )
    company_code_item = first_scalar_for_keys(
        power_body,
        {"cocode"},
    )
    city_item = first_scalar_for_keys(
        power_body,
        {"city", "cityname", "citytitle"},
    )
    city_code_item = first_scalar_for_keys(
        power_body,
        {"citycode"},
    )
    location_status_item = first_scalar_for_keys(
        power_body,
        {"locationstatus"},
    )

    company_name = clean_text(company_item[2]) if company_item else ""
    company_code = clean_text(company_code_item[2]) if company_code_item else ""
    city = clean_text(city_item[2]) if city_item else ""
    city_code = clean_text(city_code_item[2]) if city_code_item else ""
    location_status = (
        clean_text(location_status_item[2])
        if location_status_item
        else ""
    )

    evidence: list[dict[str, str]] = []
    for field, item in (
        ("company", company_item),
        ("company_code", company_code_item),
        ("city_or_area", city_item),
        ("city_or_area_code", city_code_item),
        ("location_status", location_status_item),
    ):
        if not item:
            continue
        item_path, key, raw_value = item
        value = clean_text(raw_value)
        if not value:
            continue
        evidence.append({
            "field": field,
            "key": key[:80],
            "path": item_path[:220],
            "value": value[:160],
        })

    if not city:
        fallback["source"] = "get_power_bill_data_no_city"
        fallback["company_code"] = company_code
        fallback["location_code"] = city_code
        fallback["evidence"] = [
            *evidence,
            *list(fallback.get("evidence", [])),
        ][:20]
        return fallback

    provider_company = company_name or clean_text(fallback.get("region"))
    return {
        "province": suggested_province_from_company(provider_company),
        "county": city[:80],
        "region": provider_company[:80],
        "company_code": company_code[:80],
        "location_code": city_code[:80],
        "source": "get_power_bill_data",
        "evidence": evidence[:20],
    }


def bill_ids_in_record(record: dict[str, Any]) -> set[str]:
    result: set[str] = set()
    for key, value in scalar_items(record):
        digits = normalize_bill_id(value)
        if 8 <= len(digits) <= 30 and (BILL_KEY_RE.search(key) or str(value).strip() == digits):
            result.add(digits)
    return result


def template_pointers(value: object) -> set[str]:
    pointers: set[str] = set()
    if isinstance(value, dict):
        for child in value.values():
            pointers.update(template_pointers(child))
    elif isinstance(value, list):
        for child in value:
            pointers.update(template_pointers(child))
    elif isinstance(value, str):
        match = PLACEHOLDER_RE.fullmatch(value)
        if match:
            pointers.add(match.group(1))
    return pointers


def find_bill_record(
    bills_body: object,
    bill_id: str,
    template: object,
) -> dict[str, Any] | None:
    required = template_pointers(template)
    candidates: list[tuple[int, dict[str, Any]]] = []
    for record in walk_dicts(bills_body):
        if bill_id not in bill_ids_in_record(record):
            continue
        try:
            for pointer in required:
                resolve_pointer(record, pointer)
        except (KeyError, IndexError, ValueError, TypeError):
            continue
        scalar_count = sum(1 for _ in scalar_items(record))
        candidates.append((scalar_count, record))
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0])
    return candidates[0][1]


def find_alias(record: dict[str, Any], aliases: set[str]) -> object:
    for key, value in record.items():
        if normalize_key(key) in aliases and not isinstance(value, (dict, list)):
            return value
    return ""


def split_time_range(value: object) -> tuple[str, str]:
    text = clean_text(value)
    if not text:
        return "", ""
    match = re.search(
        r"(?P<from>\d{1,2}:\d{2})\s*(?:-|–|—|تا|الی)\s*(?P<to>\d{1,2}:\d{2})",
        text,
    )
    if match:
        return normalize_clock(match.group("from")), normalize_clock(match.group("to"))
    one = re.search(r"\b\d{1,2}:\d{2}\b", text)
    return (normalize_clock(one.group(0)), "") if one else (text, "")


def normalize_clock(value: object) -> str:
    text = clean_text(value)
    match = re.search(r"(?:^|\D)(\d{1,2}):(\d{2})(?:\D|$)", text)
    if not match:
        return text
    hour, minute = int(match.group(1)), int(match.group(2))
    if 0 <= hour <= 23 and 0 <= minute <= 59:
        return f"{hour:02d}:{minute:02d}"
    return text


def parse_provider_date(value: object) -> tuple[str, date | None]:
    text = clean_text(value)
    if not text:
        return "", None
    match = re.search(r"(\d{3,4})[/-](\d{1,2})[/-](\d{1,2})", text)
    if not match:
        return text, None
    year, month, day = map(int, match.groups())
    display = f"{year:04d}/{month:02d}/{day:02d}"
    try:
        if year < 1700:
            gregorian = jdatetime.date(year, month, day).togregorian()
            return display, gregorian
        return display, date(year, month, day)
    except ValueError:
        return display, None


def start_at_utc(provider_date: date | None, from_time: str) -> str:
    if not provider_date:
        return ""
    match = re.fullmatch(r"(\d{2}):(\d{2})", from_time)
    if not match:
        return ""
    local = datetime.combine(
        provider_date,
        dt_time(int(match.group(1)), int(match.group(2))),
        tzinfo=TEHRAN,
    )
    return local.astimezone(timezone.utc).isoformat()


def record_score(record: dict[str, Any]) -> int:
    keys = {normalize_key(key) for key in record}
    return (
        4 * len(keys.intersection(ADDRESS_ALIASES))
        + 3 * len(keys.intersection(DATE_ALIASES))
        + 3 * len(keys.intersection(START_ALIASES))
        + 2 * len(keys.intersection(END_ALIASES))
        + len(keys.intersection(DESCRIPTION_ALIASES))
    )


def normalize_outage_record(record: dict[str, Any]) -> dict[str, str] | None:
    address = clean_text(find_alias(record, ADDRESS_ALIASES))
    raw_date = find_alias(record, DATE_ALIASES)
    date_text, gregorian = parse_provider_date(raw_date)
    raw_start = find_alias(record, START_ALIASES)
    raw_end = find_alias(record, END_ALIASES)
    from_time, ranged_to = split_time_range(raw_start)
    to_time = normalize_clock(raw_end) or ranged_to
    description_parts = []
    for key, value in record.items():
        if normalize_key(key) in DESCRIPTION_ALIASES:
            text = clean_text(value)
            if text and text not in description_parts:
                description_parts.append(text)
    description = " - ".join(description_parts)
    provider_id = clean_text(find_alias(record, ID_ALIASES))
    if not address and not date_text and not from_time and not description:
        return None
    identity = "\u001f".join((provider_id, date_text, from_time, to_time, address, description))
    return {
        "outage_key": hashlib.sha256(identity.encode("utf-8")).hexdigest(),
        "outage_date": date_text,
        "from_time": from_time,
        "to_time": to_time,
        "start_at_utc": start_at_utc(gregorian, from_time),
        "address": address,
        "description": description,
        "provider_outage_id": provider_id,
    }


def extract_outages(response_body: object) -> list[dict[str, str]]:
    candidates: list[dict[str, str]] = []
    seen: set[str] = set()
    for record in walk_dicts(response_body):
        if record_score(record) < 3:
            continue
        normalized = normalize_outage_record(record)
        if not normalized:
            continue
        key = normalized["outage_key"]
        if key in seen:
            continue
        seen.add(key)
        candidates.append(normalized)
    candidates.sort(key=lambda row: (row["start_at_utc"] == "", row["start_at_utc"], row["outage_date"], row["from_time"]))
    return candidates


def provider_data_is_empty(response_body: object) -> bool:
    if isinstance(response_body, dict):
        for key, value in response_body.items():
            if normalize_key(key) == "data":
                return value in (None, "", [], {})
    return False


def post_worker(path: str, payload: object) -> dict[str, Any]:
    session = requests.Session()
    session.trust_env = False
    response = session.post(
        worker_base_url() + path,
        headers=worker_headers(),
        json=payload,
        timeout=45,
    )
    response.raise_for_status()
    body = response.json()
    return body if isinstance(body, dict) else {"result": body}


def send_health(status: str, detail: str, expires: datetime | None) -> None:
    try:
        post_worker(
            "/special/provider-health",
            {
                "provider_key": "bargheman",
                "status": status,
                "detail": detail[:1000],
                "token_expires_at": expires.isoformat() if expires else None,
                "checked_at": datetime.now(timezone.utc).isoformat(),
            },
        )
    except Exception as exc:
        print(f"Provider health report failed: {exc}", file=sys.stderr)


def get_targets() -> list[dict[str, Any]]:
    session = requests.Session()
    session.trust_env = False
    response = session.get(
        worker_base_url() + "/special/fetch-config",
        headers=worker_headers(),
        timeout=45,
    )
    response.raise_for_status()
    body = response.json()
    targets = body.get("targets") if isinstance(body, dict) else None
    if not isinstance(targets, list):
        raise RuntimeError("Worker returned an invalid special fetch configuration.")
    return [target for target in targets if isinstance(target, dict)]


def fetch_bills_body(
    session: requests.Session,
    headers: dict[str, str],
) -> object:
    response = session.get(
        API_BASE + GET_BILLS_PATH,
        params={"_timeStamp": str(int(time.time() * 1000))},
        headers=headers,
        timeout=45,
    )

    if response.status_code in (401, 403):
        raise RuntimeError(
            f"Bargheman GetBills authorization was rejected "
            f"with HTTP {response.status_code}."
        )

    response.raise_for_status()
    return response.json()


def fetch_power_bill_body(
    session: requests.Session,
    headers: dict[str, str],
    template: object,
    bill_record: dict[str, Any],
    bill_id: str,
) -> object:
    body = render_template(template, bill_record, bill_id)
    response = session.post(
        API_BASE + POWER_BILL_PATH,
        headers=headers,
        data=json.dumps(
            body,
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8"),
        timeout=45,
    )

    if response.status_code in (401, 403):
        raise RuntimeError(
            f"Bargheman GetPowerBillData authorization was rejected "
            f"with HTTP {response.status_code}."
        )

    response.raise_for_status()
    result = response.json()
    detail = bargheman_error_text(result)

    if provider_data_is_empty(result) and detail:
        raise RuntimeError(detail)

    return result


def bargheman_error_text(body: object) -> str:
    if not isinstance(body, dict):
        return ""

    error = body.get("error")

    if isinstance(error, dict):
        for key in ("message", "Message", "description", "detail"):
            value = clean_text(error.get(key))
            if value:
                return value

    if error not in (None, "", [], {}):
        value = clean_text(error)
        if value:
            return value

    return clean_text(body.get("message"))


def add_bill_to_bargheman(
    session: requests.Session,
    headers: dict[str, str],
    bill_id: str,
    bill_title: str,
) -> None:
    payload = {
        "No": None,
        "id": None,
        "bill_title": bill_title[:60],
        "bill_identifier": bill_id,
        "bill_type": 2,
        "status": None,
    }

    response = session.post(
        API_BASE + ADD_BILL_PATH,
        headers=headers,
        data=json.dumps(
            payload,
            ensure_ascii=False,
            separators=(",", ":"),
        ).encode("utf-8"),
        timeout=45,
    )

    if response.status_code in (401, 403):
        raise RuntimeError(
            f"Bargheman AddBill authorization was rejected "
            f"with HTTP {response.status_code}."
        )

    response.raise_for_status()

    try:
        body = response.json()
    except ValueError as exc:
        raise RuntimeError(
            "Bargheman AddBill returned invalid JSON."
        ) from exc

    if not isinstance(body, dict):
        raise RuntimeError(
            "Bargheman AddBill returned an invalid response."
        )

    api_status = body.get("status")
    api_error = body.get("error")

    if api_status not in (200, "200") or api_error not in (
        None,
        "",
        [],
        {},
    ):
        detail = bargheman_error_text(body)
        raise RuntimeError(
            detail or "Bargheman rejected automatic bill registration."
        )


def main() -> int:
    authorization = required_env("BARGHEMAN_AUTHORIZATION")
    template_text = required_env("BARGHEMAN_PLANNED_TEMPLATE")
    power_template_text = required_env("BARGHEMAN_POWER_TEMPLATE")
    try:
        template = json.loads(template_text)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"BARGHEMAN_PLANNED_TEMPLATE is invalid JSON: {exc}") from exc
    try:
        power_template = json.loads(power_template_text)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"BARGHEMAN_POWER_TEMPLATE is invalid JSON: {exc}") from exc
    expires = decode_jwt_exp(authorization)
    now = datetime.now(timezone.utc)
    if expires and expires <= now:
        send_health("expired", "JWT برق‌من منقضی شده است.", expires)
        raise RuntimeError("Bargheman JWT has expired. Run bargheman_bootstrap.py again.")

    targets = get_targets()
    headers = {
        "Accept": "application/json, text/plain, */*",
        "Content-Type": "application/json; charset=UTF-8",
        "Origin": "https://bargheman.com",
        "Referer": "https://bargheman.com/",
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/149.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "fa-IR,fa;q=0.9,en-US;q=0.8,en;q=0.7",
        "Sec-Fetch-Dest": "empty",
        "Sec-Fetch-Mode": "cors",
        "Sec-Fetch-Site": "cross-site",
        "Authorization": authorization,
    }
    session = requests.Session()
    session.trust_env = False

    try:
        bills_response = session.get(
            API_BASE + GET_BILLS_PATH,
            params={"_timeStamp": str(int(time.time() * 1000))},
            headers=headers,
            timeout=45,
        )
        if bills_response.status_code in (401, 403):
            content_type = bills_response.headers.get("Content-Type", "")
            server = bills_response.headers.get("Server", "")
            diagnostic = (
                f"GetBills returned HTTP {bills_response.status_code}; "
                f"content-type={content_type or 'unknown'}; "
                f"server={server or 'unknown'}; "
                f"response-bytes={len(bills_response.content)}. "
                "JWT is not expired. Possible runner IP or request-header restriction."
            )
            print(f"Bargheman access diagnostic: {diagnostic}", file=sys.stderr)
            health_status = (
                "auth_failed"
                if bills_response.status_code == 401
                else "access_rejected"
            )
            send_health(health_status, diagnostic, expires)
            raise RuntimeError(
                f"Bargheman GetBills access was rejected with HTTP "
                f"{bills_response.status_code}. JWT is not expired."
            )
        bills_response.raise_for_status()
        bills_body = bills_response.json()
    except requests.RequestException as exc:
        send_health("network_error", f"GetBills failed: {exc}", expires)
        raise

    results: list[dict[str, Any]] = []
    for target in targets:
        request_id = clean_text(target.get("request_id"))
        bill_id = normalize_bill_id(target.get("bill_id"))
        if not re.fullmatch(r"[a-f0-9]{32}", request_id, re.IGNORECASE) or not bill_id:
            continue
        record = find_bill_record(bills_body, bill_id, template)
        if not record:
            registration_error = ""

            bill_title = clean_text(
                target.get("request_label")
                or target.get("label")
                or target.get("title")
            )[:60]

            if not bill_title:
                bill_title = f"BBS {bill_id[-4:]}"

            try:
                add_bill_to_bargheman(
                    session,
                    headers,
                    bill_id,
                    bill_title,
                )
            except Exception as exc:
                registration_error = str(exc)[:700]

            # AddBill normally becomes visible immediately, but retry
            # GetBills briefly to tolerate provider-side propagation.
            for retry_delay in (0, 1, 2):
                if retry_delay:
                    time.sleep(retry_delay)

                try:
                    bills_body = fetch_bills_body(session, headers)
                except Exception as exc:
                    registration_error = str(exc)[:700]
                    break

                record = find_bill_record(
                    bills_body,
                    bill_id,
                    template,
                )

                if record:
                    break

            if not record:
                error = (
                    "??? ?????? ??? ????? ??? ?? ?????? "
                    "????? ?? ????? ???."
                )

                if registration_error:
                    error = f"{error} {registration_error}"

                results.append({
                    "request_id": request_id,
                    "status": "not_registered",
                    "error": error[:1000],
                    "provider_region": {
                        "province": "",
                        "county": "",
                        "region": "",
                        "source": "add_bill_not_confirmed",
                        "evidence": [],
                    },
                    "outages": [],
                })
                continue

        region_metadata = provider_region_metadata(record)
        try:
            power_body = fetch_power_bill_body(
                session,
                headers,
                power_template,
                record,
                bill_id,
            )
            region_metadata = provider_location_metadata(
                record,
                power_body,
            )
        except Exception as exc:
            fallback_evidence = list(region_metadata.get("evidence", []))
            fallback_evidence.append({
                "field": "power_bill_error",
                "key": "GetPowerBillData",
                "path": POWER_BILL_PATH,
                "value": clean_text(exc)[:160],
            })
            region_metadata["source"] = "get_bills_fallback"
            region_metadata["company_code"] = ""
            region_metadata["location_code"] = ""
            region_metadata["evidence"] = fallback_evidence[:20]

        try:
            body = render_template(template, record, bill_id)
            response = session.post(
                API_BASE + PLANNED_PATH,
                headers=headers,
                data=json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode("utf-8"),
                timeout=45,
            )
            if response.status_code in (401, 403):
                send_health("auth_failed", f"PlannedBlackoutsReport returned HTTP {response.status_code}.", expires)
                raise RuntimeError("Bargheman authorization was rejected.")
            response.raise_for_status()
            response_body = response.json()
            outages = extract_outages(response_body)
            if not outages and not provider_data_is_empty(response_body):
                results.append({
                    "request_id": request_id,
                    "status": "parse_error",
                    "error": "پاسخ برق‌من دریافت شد اما ساختار خاموشی قابل تشخیص نبود؛ Bootstrap/Parser باید بررسی شود.",
                    "provider_region": region_metadata,
                    "outages": [],
                })
            else:
                results.append({
                    "request_id": request_id,
                    "status": "ok",
                    "error": "",
                    "provider_region": region_metadata,
                    "outages": outages,
                })
        except Exception as exc:
            results.append({
                "request_id": request_id,
                "status": "error",
                "error": str(exc)[:1000],
                "provider_region": region_metadata,
                "outages": [],
            })

    fetched_at = datetime.now(timezone.utc).isoformat()
    sync_result = post_worker(
        "/special/sync",
        {
            "provider": "bargheman",
            "fetched_at": fetched_at,
            "results": results,
        },
    )

    successful_count = sum(1 for item in results if item.get("status") == "ok")
    if targets and successful_count == 0:
        statuses = ", ".join(
            sorted({clean_text(item.get("status")) or "error" for item in results})
        )
        send_health(
            "fetch_failed",
            f"هیچ قبضی Fetch موفق نداشت. وضعیت‌ها: {statuses or 'بدون نتیجه'}",
            expires,
        )
    elif expires and (expires - now).total_seconds() <= 14 * 24 * 60 * 60:
        send_health("expiring", "JWT برق‌من کمتر از ۱۴ روز دیگر منقضی می‌شود.", expires)
    else:
        send_health("ok", "API برق‌من با موفقیت پاسخ داد.", expires)

    diagnostics = []
    target_by_request = {
        clean_text(target.get("request_id")): target
        for target in targets
        if isinstance(target, dict)
    }
    for item in results:
        request_id = clean_text(item.get("request_id"))
        target = target_by_request.get(request_id, {})
        diagnostics.append({
            "request_id": request_id,
            "bill_last4": clean_text(target.get("bill_id_last4")),
            "status": clean_text(item.get("status")),
            "error": clean_text(item.get("error"))[:500],
            "provider_region": item.get("provider_region", {}),
            "outage_count": len(item.get("outages", []))
                if isinstance(item.get("outages"), list) else 0,
        })

    print(json.dumps({
        "ok": True,
        "target_count": len(targets),
        "result_count": len(results),
        "successful_count": successful_count,
        "results": diagnostics,
        "worker": sync_result,
        "token_expires_at": expires.isoformat() if expires else None,
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Bargheman special fetch failed: {exc}", file=sys.stderr)
        raise SystemExit(1)
