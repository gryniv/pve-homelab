# The monitor's brightness in a Windows VM with a passed-through GPU: Twinkle Tray, a brightness
# slider in the tray in the style of Windows 11, with hotkeys. Windows owns the GPU and talks to the
# monitor itself over DDC/CI (no key, no host involved); the menu and Linux VMs see what it sets.
#
#   powershell -ExecutionPolicy Bypass -File install-brightness.ps1
#
# Run it as the user who sits at the VM (winget installs Twinkle Tray for that user).
$ErrorActionPreference = 'Stop'

if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
    throw 'winget is missing: install "App Installer" from the Microsoft Store first.'
}
Write-Host '==> Twinkle Tray'
winget install --exact --id xanderfrangos.twinkletray --scope user `
    --accept-source-agreements --accept-package-agreements --silent
if ($LASTEXITCODE -ne 0 -and $LASTEXITCODE -ne -1978335189) {   # -1978335189: already installed
    throw "winget failed ($LASTEXITCODE)"
}

$exe = Join-Path $env:LOCALAPPDATA 'Programs\twinkle-tray\Twinkle Tray.exe'
if (Test-Path $exe) {
    Start-Process $exe
    Write-Host '==> started: the sun icon in the tray. Settings -> Hotkeys for brightness keys'
    Write-Host '    (e.g. Ctrl+Alt+Up/Down); it starts with Windows by itself.'
} else {
    Write-Host '==> installed; start "Twinkle Tray" from the Start menu once.'
}
