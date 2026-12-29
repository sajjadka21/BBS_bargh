# راهنمای توسعه به سایر استان‌ها و دریافت PDF/OCR

این راهنما دو مسیر قانونی و عملی را برای پوشش سایر استان‌ها و شهرها روی معماری فعلی `BBS_bargh` مشخص می‌کند:

---

## ۱. پایپ‌لاین سبک دریافت از PDF / Excel / تصویر (`pdf_outage_ingest.py`)

اسکریپت [pdf_outage_ingest.py](pdf_outage_ingest.py) به‌ترتیب سبک‌ترین روش را امتحان می‌کند و فقط در صورت اسکن‌بودن فایل سراغ OCR می‌رود:

1. **فایل‌های Excel (`.xlsx`)** با `openpyxl` (هم‌اکنون نصب است)
2. **فایل‌های PDF متنی (`.pdf`)** با `pdfplumber` یا `pypdf`
3. **تصاویر یا PDFهای اسکن‌شده** با `pytesseract` (زبان `fas+eng`)

### نصب وابستگی‌های اختیاری
```powershell
pip install -r requirements-pdf-ocr.txt
```
برای OCR فارسی تصاویر/PDF اسکن‌شده:
- نصب **Tesseract OCR** روی ویندوز به همراه فایل زبان `fas.traineddata`
- برای PDF اسکن‌شده: نصب **Poppler** (برای `pdf2image`)

### نحوه استفاده
```powershell
# ۱. کشف لینک‌های عمومی PDF/Excel/تصویر در صفحات اطلاعیه (مثل غرب مازندران)
python pdf_outage_ingest.py --discover

# ۲. تست و پیش‌نمایش امن (dry-run پیش‌فرض — بدون ارسال به Worker)
python pdf_outage_ingest.py --file notice.xlsx --city-key chalus --date 1405/10/08
python pdf_outage_ingest.py --file notice.pdf --city-key chalus --date 1405/10/08

# ۳. ارسال نهایی به Worker پس از بررسی خروجی
python pdf_outage_ingest.py --file notice.pdf --city-key chalus --post
```

> نکته: اگر صفحه‌ای لاگین یا کپچا بخواهد (مثل `khamooshi.tvedc.ir` یا `khamooshi.edch.ir`) به آن اضافه نمی‌شود؛ فقط صفحات اطلاعیه کاملاً عمومی در `PUBLIC_NOTICE_SOURCES` ثبت می‌شوند.

---

## ۲. مدل «اشتراک‌گذاری ناشناس خاموشی محله» روی `region_catalog`

چون خاموشی‌ها در سطح فیدر/محله رخ می‌دهند و `bargheman.com` کل ۳۱ استان ایران را پوشش می‌دهد:

- **وضعیت فعلی دیتابیس:** جداول `region_catalog`، `special_lookup_requests` و `special_outage_results` از قبل شرکت توزیع واقعی (`co_code_title`)، استان، شهرستان و خاموشی‌ها را ذخیره می‌کنند.
- **حداقل تغییر لازم برای مرحله بعدی:**
  1. افزودن ستون رضایت کاربر به `special_lookup_requests`:
     `share_region_anonymously INTEGER NOT NULL DEFAULT 0`
  2. هنگام همگام‌سازی موفق قبض در `special-outages.ts`، اگر `share_region_anonymously = 1` و منطقه در `region_catalog` دارای `status = 'approved'` و `linked_city_key` باشد، فقط **آدرس، تاریخ، ساعت شروع و پایان** (بدون شناسه قبض، نام یا چت‌آیدی کاربر) به‌عنوان رکورد عمومی آن `linked_city_key` ذخیره شود.
  3. در پنل کاربر («قبض من»)، کاربر خودش با یک دکمه انتخاب می‌کند که آیا زمان خاموشی محله‌اش برای کمک به همشهری‌ها به‌صورت کاملاً ناشناس نمایش داده شود یا نه.
