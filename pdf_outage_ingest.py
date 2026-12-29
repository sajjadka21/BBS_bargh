#!/usr/bin/env python3
"""Lightweight multi-province outage ingestion from public PDF/Excel/Image notices.

Extraction order (lightweight first, OCR only as fallback):
1. Excel (.xlsx) via openpyxl
2. Text-based PDF (.pdf) via pdfplumber or pypdf
3. Scanned PDF / Image (.png/.jpg/.jpeg/.webp) via pytesseract (fas+eng)

Defaults to --dry-run so parsed rows can be reviewed before posting to Worker /sync.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import sys
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote, urljoin
from zoneinfo import ZoneInfo

import requests

try:
    import truststore

    truststore.inject_into_ssl()
except ImportError:
    pass

from khamooshi_notify import (
    clean_text,
    derive_time_range,
    extract_address_block_code,
    persian_api_date,
    post_snapshot,
)

IRAN_TZ = ZoneInfo("Asia/Tehran")
DEFAULT_TIMEOUT = (10, 30)

# Public notice pages that do NOT require login or CAPTCHA.
PUBLIC_NOTICE_SOURCES: list[dict[str, str]] = [
    {
        "key": "west_mazandaran_notice_page",
        "province": "مازندران (غرب)",
        "url": "https://bargh-gmaz.ir/" + quote("برنامه-خاموشی-احتمالی"),
    },
    {
        "key": "gilan_portal",
        "province": "گیلان",
        "url": "https://gilanpdc.ir/",
    },
    {
        "key": "isfahan_province_portal",
        "province": "اصفهان",
        "url": "https://epedc.ir/",
    },
    {
        "key": "tehran_great_portal",
        "province": "تهران بزرگ",
        "url": "https://tbtb.ir/",
    },
    {
        "key": "kerman_portal",
        "province": "کرمان",
        "url": "https://kedc.ir/",
    },
]

DATE_RE = re.compile(r"(\d{4})[/-](\d{1,2})[/-](\d{1,2})")
TIME_RANGE_RE = re.compile(
    r"(\d{1,2}:\d{2})\s*(?:-|–|—|تا|الی)\s*(\d{1,2}:\d{2})"
)
SINGLE_TIME_RE = re.compile(r"(\d{1,2}:\d{2})")
DOC_LINK_RE = re.compile(
    r"""(?:href|src)=["']([^"'#?]+?\.(?:pdf|xlsx?|csv|jpe?g|png|webp)(?:\?[^"']*)?)["']""",
    re.IGNORECASE,
)


def _ascii_digits(text: str) -> str:
    return text.translate(
        str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
    )


def discover_public_documents(url: str) -> list[str]:
    """Return discovered PDF/Excel/Image URLs from a public notice page."""
    session = requests.Session()
    session.trust_env = False
    try:
        response = session.get(url, timeout=DEFAULT_TIMEOUT)
        response.raise_for_status()
    except requests.RequestException:
        session.close()
        session = requests.Session()
        session.trust_env = True
        response = session.get(url, timeout=DEFAULT_TIMEOUT)
        response.raise_for_status()
    finally:
        session.close()

    links: list[str] = []
    seen: set[str] = set()
    for match in DOC_LINK_RE.findall(response.text):
        lower = match.lower()
        # Skip common layout/theme/logo assets.
        if any(
            skip in lower
            for skip in (
                "/assets/images/",
                "logo",
                "banner",
                "icon",
                "avatar",
                "sprite",
                "title.",
                "close.",
                "map.",
                "favicon",
            )
        ):
            continue
        absolute = urljoin(url, match.strip())
        if absolute not in seen:
            seen.add(absolute)
            links.append(absolute)
    return links


def extract_text_from_pdf(path: Path) -> str:
    """Extract embedded text from a PDF using pdfplumber or pypdf."""
    chunks: list[str] = []

    try:
        import pdfplumber  # type: ignore

        with pdfplumber.open(str(path)) as pdf:
            for page in pdf.pages:
                page_text = page.extract_text() or ""
                if page_text.strip():
                    chunks.append(page_text)
        return "\n".join(chunks).strip()
    except ImportError:
        pass

    try:
        from pypdf import PdfReader  # type: ignore

        reader = PdfReader(str(path))
        for page in reader.pages:
            page_text = page.extract_text() or ""
            if page_text.strip():
                chunks.append(page_text)
        return "\n".join(chunks).strip()
    except ImportError:
        pass

    raise RuntimeError(
        "No PDF text extractor installed. Install: pip install -r requirements-pdf-ocr.txt"
    )


def extract_text_with_ocr(path: Path, lang: str = "fas+eng") -> str:
    """Run lightweight Tesseract OCR on an image or scanned PDF."""
    try:
        import pytesseract  # type: ignore
        from PIL import Image  # type: ignore
    except ImportError as exc:
        raise RuntimeError(
            "OCR dependencies missing. Install: pip install pytesseract Pillow "
            "and install Tesseract OCR with Persian ('fas') traineddata."
        ) from exc

    # Auto-detect default Windows Tesseract installation if not yet on PATH.
    if shutil.which("tesseract") is None:
        win_tesseract = Path(r"C:\Program Files\Tesseract-OCR\tesseract.exe")
        if win_tesseract.exists():
            pytesseract.pytesseract.tesseract_cmd = str(win_tesseract)

    # Prefer user-local tessdata dir when Persian ('fas') data is stored there.
    local_app_data = os.environ.get("LOCALAPPDATA", "")
    if local_app_data:
        user_tessdata = Path(local_app_data) / "tesseract" / "tessdata"
        if (user_tessdata / "fas.traineddata").exists():
            os.environ["TESSDATA_PREFIX"] = str(user_tessdata)

    suffix = path.suffix.lower()
    images: list[Any] = []

    if suffix == ".pdf":
        try:
            from pdf2image import convert_from_path  # type: ignore
        except ImportError as exc:
            raise RuntimeError(
                "Scanned PDF OCR requires pdf2image + Poppler. "
                "Install: pip install pdf2image"
            ) from exc
        images = convert_from_path(str(path), dpi=200)
    else:
        images = [Image.open(str(path))]

    texts: list[str] = []
    for image in images:
        text = pytesseract.image_to_string(image, lang=lang)
        if text.strip():
            texts.append(text)
    return "\n".join(texts).strip()


def extract_rows_from_xlsx(path: Path, fallback_date: str) -> list[dict[str, Any]]:
    """Extract outage rows from an Excel workbook (.xlsx)."""
    try:
        import openpyxl  # type: ignore
    except ImportError as exc:
        raise RuntimeError("openpyxl is required for .xlsx files.") from exc

    wb = openpyxl.load_workbook(str(path), read_only=True, data_only=True)
    lines: list[str] = []
    try:
        for ws in wb.worksheets:
            for row in ws.iter_rows(values_only=True):
                cells = [clean_text(c) for c in row if c is not None and str(c).strip()]
                if cells:
                    lines.append(" | ".join(cells))
    finally:
        wb.close()

    return parse_outage_lines("\n".join(lines), fallback_date)


def parse_outage_lines(raw_text: str, fallback_date: str) -> list[dict[str, Any]]:
    """Parse free-form Persian notice/table lines into Worker /sync rows."""
    rows: list[dict[str, Any]] = []
    seen: set[tuple[str, str, str]] = set()
    active_date = clean_text(fallback_date)

    for raw_line in raw_text.splitlines():
        line = clean_text(raw_line)
        if len(line) < 6:
            continue

        ascii_line = _ascii_digits(line)

        # Update active date if line specifies a Jalali date.
        date_match = DATE_RE.search(ascii_line)
        line_date = active_date
        if date_match:
            y, m, d = map(int, date_match.groups())
            if 1300 <= y <= 1600 and 1 <= m <= 12 and 1 <= d <= 31:
                line_date = clean_text(f"{y:04d}/{m:02d}/{d:02d}")
                active_date = line_date

        # Require at least a time range or HH:MM time to treat a line as an outage row.
        range_match = TIME_RANGE_RE.search(ascii_line)
        if range_match:
            raw_time = f"{range_match.group(1)} - {range_match.group(2)}"
            from_time, to_time = derive_time_range(raw_time)
            address_part = TIME_RANGE_RE.sub(" ", ascii_line)
        else:
            time_match = SINGLE_TIME_RE.search(ascii_line)
            if not time_match:
                continue
            from_time, to_time = derive_time_range(time_match.group(1))
            address_part = SINGLE_TIME_RE.sub(" ", ascii_line, count=1)

        if date_match:
            address_part = DATE_RE.sub(" ", address_part)

        # Clean table separators and leftover noise.
        address = clean_text(re.sub(r"[|]+", " - ", address_part))
        address = address.strip(" -،,:")
        if len(address) < 4:
            continue

        key = (address, line_date, clean_text(from_time))
        if key in seen:
            continue
        seen.add(key)

        block_code = extract_address_block_code(address)
        rows.append(
            {
                "address": address,
                "type": "برنامه‌ریزی‌شده - منبع عمومی PDF/OCR",
                "from": clean_text(from_time),
                "to": clean_text(to_time),
                "date": line_date,
                "outage_numbers": [block_code] if block_code else [],
                "source_city_ids": [],
            }
        )

    return rows


def extract_from_file(
    path: Path,
    fallback_date: str,
    use_ocr: bool = True,
    ocr_lang: str = "fas+eng",
) -> tuple[list[dict[str, Any]], str]:
    """Return (parsed_rows, method_used)."""
    suffix = path.suffix.lower()
    if suffix == ".xlsx":
        return extract_rows_from_xlsx(path, fallback_date), "xlsx"

    if suffix == ".txt":
        text = path.read_text(encoding="utf-8")
        return parse_outage_lines(text, fallback_date), "text"

    if suffix == ".pdf":
        text = ""
        try:
            text = extract_text_from_pdf(path)
        except RuntimeError:
            if not use_ocr:
                raise
        if len(text.strip()) >= 20:
            return parse_outage_lines(text, fallback_date), "pdf-text"
        if not use_ocr:
            return [], "pdf-empty-no-ocr"
        ocr_text = extract_text_with_ocr(path, lang=ocr_lang)
        return parse_outage_lines(ocr_text, fallback_date), "pdf-ocr"

    if suffix in (".png", ".jpg", ".jpeg", ".webp"):
        if not use_ocr:
            raise RuntimeError("Image files require OCR (remove --no-ocr).")
        ocr_text = extract_text_with_ocr(path, lang=ocr_lang)
        return parse_outage_lines(ocr_text, fallback_date), "image-ocr"

    raise RuntimeError(f"Unsupported file extension: {suffix}")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Parse public outage PDF/Excel/Image notices into Worker /sync format."
    )
    parser.add_argument("--discover", action="store_true", help="Scan public notice pages for files.")
    parser.add_argument("--file", type=str, help="Local PDF, XLSX, TXT, or image file to parse.")
    parser.add_argument("--city-key", type=str, default="", help="Target Worker city_key.")
    parser.add_argument("--date", type=str, default="", help="Fallback Jalali date (YYYY/MM/DD).")
    parser.add_argument("--no-ocr", action="store_true", help="Disable Tesseract OCR fallback.")
    parser.add_argument("--ocr-lang", type=str, default="fas+eng", help="Tesseract language pack.")
    parser.add_argument(
        "--post",
        action="store_true",
        help="POST parsed rows to WORKER_SYNC_URL (default is safe dry-run).",
    )
    args = parser.parse_args()

    iran_now = datetime.now(IRAN_TZ)
    jalali_date, _ = persian_api_date(iran_now)
    fallback_date = args.date.strip() or jalali_date

    if args.discover:
        report = []
        for source in PUBLIC_NOTICE_SOURCES:
            try:
                docs = discover_public_documents(source["url"])
                report.append({**source, "documents": docs, "error": ""})
            except Exception as exc:
                report.append({**source, "documents": [], "error": str(exc)[:300]})
        print(json.dumps({"ok": True, "sources": report}, ensure_ascii=False, indent=2))
        return 0

    if not args.file:
        parser.error("Provide --file or --discover.")

    file_path = Path(args.file)
    if not file_path.exists():
        raise RuntimeError(f"File not found: {file_path}")

    rows, method = extract_from_file(
        file_path,
        fallback_date=fallback_date,
        use_ocr=not args.no_ocr,
        ocr_lang=args.ocr_lang,
    )

    payload = {
        "source": f"pdf-ingest-{method}",
        "fetched_at": iran_now.isoformat(),
        "jalali_date": fallback_date,
        "cities": [
            {
                "city_key": args.city_key or "unassigned",
                "snapshot_date": clean_text(fallback_date),
                "rows": rows,
                "observations": [],
                "source_city_ids": [],
                "sources_complete": True,
            }
        ],
    }

    if not args.post:
        print(
            json.dumps(
                {
                    "ok": True,
                    "dry_run": True,
                    "method": method,
                    "row_count": len(rows),
                    "payload": payload,
                },
                ensure_ascii=False,
                indent=2,
            )
        )
        return 0

    if not args.city_key:
        raise RuntimeError("--city-key is required when using --post.")
    if not rows:
        raise RuntimeError("No outage rows parsed; refusing to post empty snapshot.")

    result = post_snapshot(payload)
    print(json.dumps({"ok": True, "method": method, "row_count": len(rows), "worker": result}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
