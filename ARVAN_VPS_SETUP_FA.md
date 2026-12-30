# راه‌اندازی ایزوله روی سرور ابر آروان (`day-menu`)

این روش کاملاً **جدا از سرویس `day-menu`** داخل مسیر `/opt/bbs-bargh-fetcher` نصب می‌شود و هیچ هزینه اضافه‌ای روی پلن فعلی سرور (`eco-small4`) ایجاد نمی‌کند.

## ۱. تست اتصال (فقط خواندنی)
از SSH یا کنسول وب آروان روی `95.38.235.200`:
```bash
curl -fsSL https://raw.githubusercontent.com/sajjadka21/BBS_bargh/main/deploy_arvan_cron.sh -o deploy_arvan_cron.sh
bash deploy_arvan_cron.sh --check
```
اگر هر سه آدرس کد HTTP برگردانند (`404` روی `saapa.ir` یعنی TLS و هاست سالم است)، ادامه بده.

## ۲. نصب ایزوله (حدود ۵ مگابایت)
```bash
bash deploy_arvan_cron.sh --install
nano /opt/bbs-bargh-fetcher/.env
```
در فایل `.env` مقادیر زیر را وارد و ذخیره کن:
- `WORKER_SYNC_SECRET`
- `BARGHEMAN_AUTHORIZATION`
- `BARGHEMAN_PLANNED_TEMPLATE`

## ۳. تست دستی قبل از فعال‌سازی Cron
```bash
/opt/bbs-bargh-fetcher/run_maztozi.sh && tail -n 30 /var/log/bbs-bargh/maztozi.log
/opt/bbs-bargh-fetcher/run_bargheman.sh && tail -n 30 /var/log/bbs-bargh/bargheman.log
```

## ۴. فعال‌سازی Cron ساعتی و روزانه
```bash
bash deploy_arvan_cron.sh --install-cron
```

پس از اینکه هر دو اجرا روی سرور آروان سبز شدند، می‌توانی زمان‌بندی‌های `Scheduled Bot Maintenance` و `Fetch Bargheman special outages` را در GitHub Actions غیرفعال کنی تا دوباره‌کاری نشود.
