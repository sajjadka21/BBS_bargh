#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import re
import sys
import time
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import jdatetime
import requests

from bargheman_special_fetch import (
    API_BASE,
    GET_BILLS_PATH,
    clean_text,
    find_bill_record,
    get_targets,
    normalize_bill_id,
    render_template,
)

TEHRAN = ZoneInfo("Asia/Tehran")
OLD_API = "https://uiapi.saapa.ir"
NEW_API = "https://uiapi2.saapa.ir"
PLANNED_PATH = "/api/ebills/PlannedBlackoutsReport"

CASES = (
    ("old_ios_simple", OLD_API, "https://ios.bargheman.com"),
    ("old_web_simple", OLD_API, "https://bargheman.com"),
    ("new_ios_simple", NEW_API, "https://ios.bargheman.com"),
    ("new_web_simple", NEW_API, "https://bargheman.com"),
)


def authorization_header() -> str:
    value = os.environ.get("BARGHEMAN_AUTHORIZATION", "").strip()

    if not value:
        raise RuntimeError("Missing BARGHEMAN_AUTHORIZATION.")

    if value.lower().startswith("bearer "):
        return value

    return f"Bearer {value}"


def headers(origin: str) -> dict[str, str]:
    result = {
        "Accept": "application/json, text/plain, */*",
        "Content-Type": "application/json; charset=UTF-8",
        "Authorization": authorization_header(),
        "Origin": origin,
        "User-Agent": (
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
            "AppleWebKit/537.36 (KHTML, like Gecko) "
            "Chrome/149.0.0.0 Safari/537.36"
        ),
        "Accept-Language": "fa-IR,fa;q=0.9,en-US;q=0.8,en;q=0.7",
    }

    if origin == "https://bargheman.com":
        result["Referer"] = "https://bargheman.com/"

    return result


def jalali_range() -> tuple[str, str]:
    today_gregorian = datetime.now(TEHRAN).date()
    tomorrow_gregorian = today_gregorian + timedelta(days=1)

    today = jdatetime.date.fromgregorian(date=today_gregorian)
    tomorrow = jdatetime.date.fromgregorian(date=tomorrow_gregorian)

    return (
        today.strftime("%Y/%m/%d"),
        tomorrow.strftime("%Y/%m/%d"),
    )


def redact(value: object) -> object:
    if isinstance(value, dict):
        return {
            str(key): redact(child)
            for key, child in value.items()
        }

    if isinstance(value, list):
        return [redact(child) for child in value[:10]]

    if isinstance(value, str):
        text = re.sub(
            r"(?i)bearer\s+[A-Za-z0-9._~-]+",
            "Bearer <redacted>",
            value,
        )
        text = re.sub(
            r"\b(\d{4})\d{4,}(\d{4})\b",
            r"\1...\2",
            text,
        )
        return text[:500]

    return value


def response_summary(
    response: requests.Response,
    elapsed_ms: int,
) -> dict[str, Any]:
    try:
        body: object = response.json()
    except ValueError:
        body = None

    result: dict[str, Any] = {
        "http_status": response.status_code,
        "elapsed_ms": elapsed_ms,
        "content_type": response.headers.get(
            "Content-Type",
            "",
        ),
        "api_status": None,
        "message": "",
        "error": None,
        "data_count": None,
    }

    if isinstance(body, dict):
        result["api_status"] = body.get("status")
        result["message"] = redact(
            clean_text(body.get("message"))
        )
        result["error"] = redact(body.get("error"))

        data = body.get("data")

        if isinstance(data, list):
            result["data_count"] = len(data)

    elif body is not None:
        result["error"] = redact(body)

    else:
        result["error"] = redact(response.text[:500])

    return result


def post_case(
    session: requests.Session,
    case_name: str,
    api_base: str,
    origin: str,
    payload: object,
) -> dict[str, Any]:
    started = time.perf_counter()

    try:
        response = session.post(
            api_base + PLANNED_PATH,
            headers=headers(origin),
            json=payload,
            timeout=40,
        )

        elapsed_ms = round(
            (time.perf_counter() - started) * 1000
        )

        result = response_summary(
            response,
            elapsed_ms,
        )

        result.update({
            "case": case_name,
            "endpoint": api_base,
            "origin": origin,
        })

        return result

    except requests.RequestException as exc:
        elapsed_ms = round(
            (time.perf_counter() - started) * 1000
        )

        return {
            "case": case_name,
            "endpoint": api_base,
            "origin": origin,
            "http_status": None,
            "elapsed_ms": elapsed_ms,
            "content_type": "",
            "api_status": None,
            "message": "",
            "error": redact(str(exc)),
            "data_count": None,
        }


def is_success(result: dict[str, Any]) -> bool:
    return (
        result.get("http_status") == 200
        and result.get("api_status") in (200, "200")
        and isinstance(result.get("data_count"), int)
    )


def current_template_result(
    session: requests.Session,
    bill_id: str,
    template: object,
) -> dict[str, Any]:
    try:
        bills_response = session.get(
            API_BASE + GET_BILLS_PATH,
            params={
                "_timeStamp": str(
                    int(time.time() * 1000)
                )
            },
            headers=headers("https://bargheman.com"),
            timeout=40,
        )

        bills_response.raise_for_status()
        bills_body = bills_response.json()

        record = find_bill_record(
            bills_body,
            bill_id,
            template,
        )

        if not record:
            return {
                "case": "current_template",
                "endpoint": NEW_API,
                "origin": "https://bargheman.com",
                "http_status": None,
                "api_status": None,
                "message": "",
                "error": (
                    "Matching GetBills record was not found."
                ),
                "data_count": None,
            }

        rendered = render_template(
            template,
            record,
            bill_id,
        )

        return post_case(
            session,
            "current_template",
            NEW_API,
            "https://bargheman.com",
            rendered,
        )

    except Exception as exc:
        return {
            "case": "current_template",
            "endpoint": NEW_API,
            "origin": "https://bargheman.com",
            "http_status": None,
            "api_status": None,
            "message": "",
            "error": redact(str(exc)),
            "data_count": None,
        }


def main() -> int:
    from_date, to_date = jalali_range()
    targets = get_targets()

    template: object | None = None
    template_text = os.environ.get(
        "BARGHEMAN_PLANNED_TEMPLATE",
        "",
    ).strip()

    if template_text:
        try:
            template = json.loads(template_text)
        except json.JSONDecodeError as exc:
            print(
                f"Template JSON is invalid: {exc}",
                file=sys.stderr,
            )

    session = requests.Session()
    session.trust_env = False

    report: dict[str, Any] = {
        "probe": "bargheman_endpoint_probe",
        "from_date": from_date,
        "to_date": to_date,
        "target_count": len(targets),
        "targets": [],
    }

    simple_success_count = 0

    for target in targets:
        bill_id = normalize_bill_id(
            target.get("bill_id")
        )

        if not bill_id:
            continue

        payload = {
            "bill_id": bill_id,
            "from_date": from_date,
            "to_date": to_date,
        }

        item: dict[str, Any] = {
            "bill_last4": bill_id[-4:],
            "tests": [],
        }

        for case_name, api_base, origin in CASES:
            result = post_case(
                session,
                case_name,
                api_base,
                origin,
                payload,
            )

            item["tests"].append(result)

            if is_success(result):
                simple_success_count += 1

            # Avoid provider rate limits while comparing variants.
            time.sleep(1)

        if template is not None:
            item["tests"].append(
                current_template_result(
                    session,
                    bill_id,
                    template,
                )
            )

        report["targets"].append(item)

    report["simple_success_count"] = (
        simple_success_count
    )
    report["simple_request_worked"] = (
        simple_success_count > 0
    )

    print(
        json.dumps(
            report,
            ensure_ascii=False,
            indent=2,
        )
    )

    return 0 if simple_success_count > 0 else 2


if __name__ == "__main__":
    raise SystemExit(main())
