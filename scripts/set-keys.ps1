param(
  [Parameter(Mandatory=$true)][string]$ResendApiKey,
  [string]$EmailFrom = "Cukur <noreply@cukur.app>",
  [string]$MidtransServerKey = "",
  [string]$MidtransMerchantId = "",
  [string]$SaasMonthlyPrice = "99000",
  [switch]$Sandbox
)
# Pasang kunci Resend + Midtrans platform ke Vercel Production (rahasia, tidak di-commit).
# Contoh: .\scripts\set-keys.ps1 -ResendApiKey "re_xxx" -EmailFrom "Cukur <noreply@domain-terverifikasi>" `
#          -MidtransServerKey "SB-Mid-server-xxx" -MidtransMerchantId "Mxxx" -SaasMonthlyPrice "99000"
$ErrorActionPreference = "Stop"
function Set-VercelEnv([string]$key, [string]$value) {
  $value | & npx --yes vercel env add $key production --force | Out-Null
  Write-Host "OK  $key"
}
Set-VercelEnv "RESEND_API_KEY" $ResendApiKey
Set-VercelEnv "EMAIL_FROM" $EmailFrom
if ($MidtransServerKey) { Set-VercelEnv "MIDTRANS_SERVER_KEY" $MidtransServerKey }
if ($MidtransMerchantId) { Set-VercelEnv "MIDTRANS_MERCHANT_ID" $MidtransMerchantId }
if ($SaasMonthlyPrice) { Set-VercelEnv "SAAS_MONTHLY_PRICE" $SaasMonthlyPrice }
Set-VercelEnv "MIDTRANS_PRODUCTION" $(if ($Sandbox) { "false" } else { "true" })
Write-Host "Selesai. Redeploy: npx vercel --prod"
