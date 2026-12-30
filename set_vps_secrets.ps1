$ErrorActionPreference = "Stop"

$KeyPath = Join-Path $env:USERPROFILE ".ssh\ar-day-menu-privatekey.pem"
$Server = "root@95.38.235.200"

if (-not (Test-Path $KeyPath)) {
    throw "SSH key not found at $KeyPath"
}

Write-Host "=== Automatic Arvan VPS Setup (BBS_bargh) ===" -ForegroundColor Cyan
Write-Host "Enter your WORKER_SYNC_SECRET (input is hidden, never saved on this PC):" -ForegroundColor Yellow
$SecureSecret = Read-Host -AsSecureString
$Bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($SecureSecret)
try {
    $PlainSecret = [Runtime.InteropServices.Marshal]::PtrToStringAuto($Bstr)
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($Bstr)
}

if ([string]::IsNullOrWhiteSpace($PlainSecret)) {
    throw "WORKER_SYNC_SECRET cannot be empty."
}

$EnvB64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($PlainSecret))
$PlainSecret = $null

$RemoteScript = @"
set -euo pipefail
APP_DIR="/opt/bbs-bargh-fetcher"
SECRET="`$(echo '$EnvB64' | base64 -d)"
python3 - "`$APP_DIR/.env" "`$SECRET" <<'PY'
import sys, pathlib
p = pathlib.Path(sys.argv[1])
secret = sys.argv[2]
lines = p.read_text(encoding="utf-8").splitlines() if p.exists() else []
out = []
found = False
for line in lines:
    if line.startswith("WORKER_SYNC_SECRET="):
        out.append(f'WORKER_SYNC_SECRET="{secret}"')
        found = True
    else:
        out.append(line)
if not found:
    out.append(f'WORKER_SYNC_SECRET="{secret}"')
p.write_text("\n".join(out) + "\n", encoding="utf-8")
PY
chmod 600 "`$APP_DIR/.env"

echo "--- Testing Maztozi sync on Arvan VPS ---"
"`$APP_DIR/run_maztozi.sh"
tail -n 20 /var/log/bbs-bargh/maztozi.log

echo "--- Enabling hourly Maztozi crontab ---"
TMP_CRON="`$(mktemp)"
crontab -l 2>/dev/null | grep -v "bbs-bargh-fetcher/run_maztozi" | grep -v "BBS_bargh hourly Maztozi" > "`$TMP_CRON" || true
{
  echo "# BBS_bargh hourly Maztozi sync (UTC :17)"
  echo "17 * * * * /opt/bbs-bargh-fetcher/run_maztozi.sh"
} >> "`$TMP_CRON"
crontab "`$TMP_CRON"
rm -f "`$TMP_CRON"
crontab -l | grep -A1 "BBS_bargh"
echo "ALL_DONE_VPS"
"@

$RemoteScript -replace "`r`n", "`n" | ssh -i $KeyPath -o ConnectTimeout=15 $Server "bash -s"
if ($LASTEXITCODE -ne 0) {
    throw "Remote setup failed. Check output above."
}

Write-Host ""
Write-Host "Maztozi is now running 24/7 on Arvan VPS (day-menu)!" -ForegroundColor Green
