# Creates the FIRST License Hub super admin. Works once: the Hub refuses after any admin exists.
# Needs: the BOOTSTRAP_TOKEN line from your secrets backup file, and a password of your choice (12+ characters).
# Run in PowerShell:   .\create-first-admin.ps1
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
$token = Read-Plain "Paste the BOOTSTRAP_TOKEN value (the text after BOOTSTRAP_TOKEN=, not shown)"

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
