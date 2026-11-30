# Creates the FIRST License Hub super admin. Works once: the Hub refuses after any admin exists.
# Needs: the BOOTSTRAP_TOKEN line from your secrets backup file, and a password of your choice (12+ characters).
# Run in PowerShell:   .\create-first-admin.ps1 -SecretsFile "C:\path\to\hub-secrets-backup.txt"
#   (with -SecretsFile the token is read from the file, so no copy/paste mistakes; without it the script asks you to paste it)
param([string]$SecretsFile)
$ExpectedKid = "f20955cc"   # the current secrets set; any other backup file is obsolete
$Hub = "https://smartmanager-license-hub-api.smartmanagers.workers.dev"

function Read-Plain($prompt) {
  $s = Read-Host $prompt -AsSecureString
  $b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)
  try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }
}

$email    = Read-Host "Your admin email"
$password = Read-Plain "Choose a password (12+ characters, not shown)"
$confirm  = Read-Plain "Repeat the password"
if ($password -ne $confirm) { Write-Host "Passwords do not match. Nothing was sent." -ForegroundColor Red; exit 1 }
if ($password.Length -lt 12) { Write-Host "Password must be at least 12 characters. Nothing was sent." -ForegroundColor Red; exit 1 }
if ($SecretsFile) {
  if (-not (Test-Path -LiteralPath $SecretsFile)) { Write-Host "File not found: $SecretsFile" -ForegroundColor Red; exit 1 }
  $lines = Get-Content -LiteralPath $SecretsFile
  $kidLine = $lines | Where-Object { $_ -like "HUB_SIGNING_KID=*" } | Select-Object -First 1
  $kid = if ($kidLine) { ($kidLine -replace "^HUB_SIGNING_KID=", "").Trim() } else { "" }
  if ($kid -ne $ExpectedKid) { Write-Host "This is NOT the current backup (its signing key id is '$kid', expected '$ExpectedKid'). Use hub-secrets-backup.txt, the one marked NEW." -ForegroundColor Red; exit 1 }
  $tokLine = $lines | Where-Object { $_ -like "BOOTSTRAP_TOKEN=*" } | Select-Object -First 1
  $token = ($tokLine -replace "^BOOTSTRAP_TOKEN=", "").Trim()
  Write-Host "Token read from the file: $($token.Length) characters (expected 32)."
  if ($token.Length -ne 32) { Write-Host "Unexpected token length. Nothing was sent." -ForegroundColor Red; exit 1 }
} else {
  $token = (Read-Plain "Paste the BOOTSTRAP_TOKEN value (the text after BOOTSTRAP_TOKEN=, not shown)").Trim().Trim('"').Trim("'")
  if ($token -like "BOOTSTRAP_TOKEN=*") { $token = $token -replace "^BOOTSTRAP_TOKEN=", "" }
  Write-Host "Token length: $($token.Length) characters (expected 32)."
  if ($token.Length -ne 32) { Write-Host "Unexpected token length: re-copy ONLY the text after BOOTSTRAP_TOKEN=. Nothing was sent." -ForegroundColor Red; exit 1 }
}

$body = @{ token = $token; email = $email; password = $password } | ConvertTo-Json
try {
  $r = Invoke-RestMethod -Method Post -Uri "$Hub/api/admin/bootstrap" -ContentType "application/json" -Headers @{ "x-hub-csrf" = "1" } -Body $body
  Write-Host "Admin created for $email." -ForegroundColor Green
  Write-Host "Sign in at: $Hub/login/"
} catch {
  $msg = $_.ErrorDetails.Message; if (-not $msg) { $msg = $_.Exception.Message }
  Write-Host "Failed: $msg" -ForegroundColor Red
  Write-Host "403 forbidden = wrong bootstrap token. 409 = an admin already exists (just sign in)."
}
