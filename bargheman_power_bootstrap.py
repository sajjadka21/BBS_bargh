#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
from typing import Any
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright

TARGET_HOST = "uiapi2.saapa.ir"
TARGET_PATH = "/api/ebills/GetPowerBillData"
DEFAULT_REPOSITORY = "sajjadka21/BBS_bargh"
DIGIT_TRANSLATION = str.maketrans(
    "۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩",
    "01234567890123456789",
)


def normalize_key(value: object) -> str:
    return re.sub(
        r"[^0-9a-zA-Z\u0600-\u06ff]+",
        "",
        str(value),
    ).lower()


def normalize_digits(value: object) -> str:
    return str(value).translate(DIGIT_TRANSLATION)


def templateize(value: Any, key: str = "") -> Any:
    normalized_key = normalize_key(key)
    if isinstance(value, dict):
        return {
            str(child_key): templateize(child, str(child_key))
            for child_key, child in value.items()
        }
    if isinstance(value, list):
        return [templateize(child, key) for child in value]

    bill_key = (
        "billidentifier" in normalized_key
        or "billid" in normalized_key
        or "شناسهقبض" in normalized_key
    )
    if bill_key:
        return "{{bill_id}}"
    return value


def contains_placeholder(value: Any) -> bool:
    if value == "{{bill_id}}":
        return True
    if isinstance(value, dict):
        return any(contains_placeholder(child) for child in value.values())
    if isinstance(value, list):
        return any(contains_placeholder(child) for child in value)
    return False


def replace_first_bill_like(value: Any) -> tuple[Any, bool]:
    if isinstance(value, dict):
        result: dict[str, Any] = {}
        replaced = False
        for key, child in value.items():
            if replaced:
                result[str(key)] = child
                continue
            next_value, did_replace = replace_first_bill_like(child)
            result[str(key)] = next_value
            replaced = did_replace
        return result, replaced

    if isinstance(value, list):
        result: list[Any] = []
        replaced = False
        for child in value:
            if replaced:
                result.append(child)
                continue
            next_value, did_replace = replace_first_bill_like(child)
            result.append(next_value)
            replaced = did_replace
        return result, replaced

    digits = re.sub(r"\D+", "", normalize_digits(value))
    if 8 <= len(digits) <= 30:
        return "{{bill_id}}", True
    return value, False


def gh_executable() -> str:
    found = shutil.which("gh")
    if found:
        return found
    fallback = r"C:\Program Files\GitHub CLI\gh.exe"
    if os.path.exists(fallback):
        return fallback
    raise RuntimeError("gh.exe was not found.")


def save_secret(repository: str, name: str, value: str) -> None:
    completed = subprocess.run(
        [
            gh_executable(),
            "secret",
            "set",
            name,
            "--repo",
            repository,
        ],
        input=value,
        text=True,
        encoding="utf-8",
        errors="strict",
        capture_output=True,
        check=False,
    )
    if completed.returncode != 0:
        detail = (completed.stderr or completed.stdout or "").strip()
        raise RuntimeError(f"Saving {name} failed: {detail}")


def main() -> int:
    repository = os.environ.get(
        "BBS_GITHUB_REPOSITORY",
        DEFAULT_REPOSITORY,
    ).strip()
    captures: list[dict[str, Any]] = []

    print("=" * 74)
    print("Bargheman power-detail template bootstrap")
    print("1. Chrome opens with a fresh profile.")
    print("2. Log in and enter the OTP.")
    print("3. Open one registered electricity bill.")
    print("4. Open the page that displays city/area and bill details.")
    print("5. Return here and press Enter.")
    print("Authorization and the request template are written only to GitHub Secrets.")
    print("No OTP, phone number, bill ID, cookie, or response body is saved to disk.")
    print("=" * 74)

    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            channel="chrome",
            headless=False,
        )
        context = browser.new_context(
            locale="fa-IR",
            service_workers="block",
        )
        page = context.new_page()
        cdp = context.new_cdp_session(page)
        cdp.send("Network.enable")

        def capture_request(params: dict[str, Any]) -> None:
            request = params.get("request") or {}
            parsed = urlsplit(str(request.get("url") or ""))
            if parsed.hostname != TARGET_HOST or parsed.path != TARGET_PATH:
                return
            if str(request.get("method") or "").upper() != "POST":
                return

            headers = request.get("headers") or {}
            authorization = ""
            for key, value in headers.items():
                if str(key).lower() == "authorization":
                    authorization = str(value).strip()
                    break

            post_data = str(request.get("postData") or "").strip()
            captures.append({
                "authorization": authorization,
                "post_data": post_data,
            })

        cdp.on("Network.requestWillBeSent", capture_request)
        page.goto(
            "https://bargheman.com",
            wait_until="domcontentloaded",
            timeout=90_000,
        )

        input("Press Enter after the city/area bill details are visible... ")
        page.wait_for_timeout(2500)
        context.close()
        browser.close()

    usable = [
        item
        for item in captures
        if item.get("authorization") and item.get("post_data")
    ]
    if not usable:
        raise RuntimeError(
            "No usable GetPowerBillData request was captured. "
            "Run the script again and open the bill detail page."
        )

    captured = usable[-1]
    try:
        body = json.loads(str(captured["post_data"]))
    except json.JSONDecodeError as exc:
        raise RuntimeError(
            "GetPowerBillData request body was not valid JSON."
        ) from exc

    template = templateize(body)
    if not contains_placeholder(template):
        template, replaced = replace_first_bill_like(template)
        if not replaced:
            raise RuntimeError(
                "The bill identifier could not be located in the request body."
            )

    template_text = json.dumps(
        template,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    save_secret(
        repository,
        "BARGHEMAN_AUTHORIZATION",
        str(captured["authorization"]),
    )
    save_secret(
        repository,
        "BARGHEMAN_POWER_TEMPLATE",
        template_text,
    )

    print(
        "Saved BARGHEMAN_AUTHORIZATION and "
        f"BARGHEMAN_POWER_TEMPLATE to {repository}."
    )
    print("Bootstrap completed. Chrome does not need to remain open.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as exc:
        print(f"Bootstrap failed: {exc}")
        raise SystemExit(1)
