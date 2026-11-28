# Root Setup Script for Vault (PowerShell)
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$RepoRoot = Split-Path -Parent (Split-Path -Parent $ScriptDir)
$SetupScript = Join-Path $RepoRoot "vault-app\scripts\setup.ps1"

if (-not (Test-Path $SetupScript)) {
    Write-Error "Could not find vault-app\scripts\setup.ps1"
    exit 1
}

& $SetupScript @args
