# Authenik8 Studio update helper (ADR-0011).
# Spawned detached by the Studio apply route. It waits for the Studio process
# to exit (so no installed file is locked), runs the SHA-256 verified
# installer silently, and relaunches Studio even when the install fails.
# Parameters must stay in sync with buildUpdateHelperCommand() in
# apps/web-studio/src/routes/update.ts.

param(
  [Parameter(Mandatory = $true)]
  [string]$Installer,

  [Parameter(Mandatory = $true)]
  [int]$StudioPid
)

$ErrorActionPreference = "Stop"
$launcher = Join-Path $PSScriptRoot "launcher.vbs"
$log = Join-Path (Join-Path $env:LOCALAPPDATA "Authenik8\Studio") "update.log"

function Write-UpdateLog([string]$Message) {
  $line = "{0} {1}" -f (Get-Date -Format "o"), $Message
  Add-Content -LiteralPath $log -Value $line -ErrorAction SilentlyContinue
}

Write-UpdateLog "update start: installer=$Installer studio pid=$StudioPid"

try {
  # The apply route answers the browser first, then shuts Studio down; wait
  # for that process to be gone before touching any installed file.
  $deadline = (Get-Date).AddMinutes(2)
  while ((Get-Date) -lt $deadline) {
    if (-not (Get-Process -Id $StudioPid -ErrorAction SilentlyContinue)) { break }
    Start-Sleep -Milliseconds 400
  }

  Write-UpdateLog "studio exited, running installer"
  $process = Start-Process -FilePath $Installer -ArgumentList "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait -PassThru
  Write-UpdateLog "installer exit code: $($process.ExitCode)"
} catch {
  Write-UpdateLog "update failed: $($_.Exception.Message)"
} finally {
  Write-UpdateLog "relaunching studio"
  Start-Process -FilePath "wscript.exe" -ArgumentList "`"$launcher`""
}
