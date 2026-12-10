# End-to-end check of the Windows in-app update (apps/shell/src/update/windows.rs)
# against real signed releases, on a disposable CI runner.
#
# 1. Install an older signed release silently into a scratch folder.
# 2. Stage a newer signed release's setup the way the daemon does
#    (~/.hypergate/updates/<v>/ plus manifest.json).
# 3. Run this build's `hypergate internal-apply-windows` and check the install
#    now reports the newer version, the result was recorded, the staged download
#    was cleaned up, and the WebView2 profile beside the binaries survived.
# 4. A tampered download is refused before anything is installed.
# 5. An install that does not report the expected version is rolled back.
#
# The setup writes the per-user registry, Start Menu, PATH and login item, so
# this refuses to run anywhere but CI: on a real machine it would repoint the
# installed Hypergate's launchers at a scratch copy.
param(
  [string]$Exe = 'apps/shell/target/debug/hypergate.exe',
  [string]$Old = '1.38.9',
  [string]$New = '1.38.11'
)

$ErrorActionPreference = 'Stop'
if ($env:CI -ne 'true') { throw 'smoke-windows-update runs only in CI: it installs Hypergate for the current user.' }

$exe = (Resolve-Path $Exe).Path
$root = Join-Path $env:RUNNER_TEMP 'hg-update-smoke'
Remove-Item -Recurse -Force $root -ErrorAction SilentlyContinue
$dl = New-Item -ItemType Directory -Force (Join-Path $root 'downloads')
$install = Join-Path $root 'Programs\Hypergate'
$env:HYPERGATE_DIR = Join-Path $root 'data'
$env:HYPERGATE_PORT = '47787'
$env:HYPERGATE_UPDATE_RELAUNCH = '0'
$arch = 'x64'

function Get-Release([string]$version, [string]$name) {
  $out = Join-Path $dl $name
  if (-not (Test-Path $out)) {
    Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/nekko-labs/hypergate/releases/download/v$version/$name" -OutFile $out
  }
  $out
}

function Get-InstalledVersion {
  (& (Join-Path $install 'hypergate.exe') --version) -join ' '
}

function Stage([string]$version, [string]$setup, [string]$sha) {
  $dir = New-Item -ItemType Directory -Force (Join-Path $env:HYPERGATE_DIR "updates\$version")
  $name = Split-Path $setup -Leaf
  Copy-Item $setup (Join-Path $dir $name) -Force
  @{ version = $version; files = @($name); sha256 = @{ $name = $sha }; stagedAt = (Get-Date).ToString('o') } |
    ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $dir 'manifest.json')
  Join-Path $dir $name
}

function Apply([string]$version, [string]$sha, [string]$setup) {
  & $exe internal-apply-windows $version $sha $setup $install 2>&1 | Out-Host
  return $LASTEXITCODE
}

function Last-Result {
  Get-Content (Join-Path $env:HYPERGATE_DIR 'updates\last-result.json') -Raw | ConvertFrom-Json
}

# 1. The older release, installed the way a person would, minus the clicks.
$oldSetup = Get-Release $Old "hypergate-$Old-windows-$arch-setup.exe"
$p = Start-Process -FilePath $oldSetup -ArgumentList '/S', "/D=$install" -Wait -PassThru
if ($p.ExitCode -ne 0) { throw "installing v$Old failed: $($p.ExitCode)" }
if ((Get-InstalledVersion) -notmatch [regex]::Escape($Old)) { throw "v$Old did not install: $(Get-InstalledVersion)" }
# The manager's WebView2 profile lives beside the binaries; the update must leave it.
New-Item -ItemType Directory -Force (Join-Path $install 'hypergate.exe.WebView2') | Out-Null
Set-Content (Join-Path $install 'hypergate.exe.WebView2\marker') 'profile'

$newSetup = Get-Release $New "hypergate-$New-windows-$arch-setup.exe"
$sums = Get-Content (Get-Release $New 'SHA256SUMS')
$sha = (($sums | Where-Object { $_ -match "\s\*?hypergate-$New-windows-$arch-setup\.exe$" }) -split '\s+')[0]
if ($sha.Length -ne 64) { throw "no SHA256SUMS entry for the v$New setup" }

# 4. A download that no longer matches its hash never runs.
$staged = Stage $New $newSetup ('0' * 64)
if ((Apply $New ('0' * 64) $staged) -eq 0) { throw 'a setup with the wrong hash was accepted' }
$r = Last-Result
if ($r.ok -or $r.error -notmatch 'changed after it was downloaded') { throw "unexpected result for the tampered setup: $($r | ConvertTo-Json)" }
if ((Get-InstalledVersion) -notmatch [regex]::Escape($Old)) { throw 'the tampered setup changed the install' }
Write-Host 'ok: tampered download refused, install untouched'

# 5. The newer setup presented as a version it is not: it installs, the version
# check fails, and the older release's files go back exactly as they were.
$before = (Get-FileHash (Join-Path $install 'hypergate.exe')).Hash
$fake = '9.9.9'
$staged = Stage $fake $newSetup $sha
if ((Apply $fake $sha $staged) -eq 0) { throw 'an install reporting the wrong version was accepted' }
$r = Last-Result
if ($r.ok -or $r.error -notmatch 'previous version was put back') { throw "unexpected rollback result: $($r | ConvertTo-Json)" }
if ((Get-FileHash (Join-Path $install 'hypergate.exe')).Hash -ne $before) { throw 'rollback did not restore hypergate.exe' }
if ((Get-InstalledVersion) -notmatch [regex]::Escape($Old)) { throw "rollback left $(Get-InstalledVersion), not v$Old" }
Remove-Item -Recurse -Force (Join-Path $env:HYPERGATE_DIR "updates\$fake")
Write-Host "ok: wrong version rolled back to v$Old"

# 3. The real update.
Remove-Item -Recurse -Force (Join-Path $env:HYPERGATE_DIR "updates\$New")
$staged = Stage $New $newSetup $sha
if ((Apply $New $sha $staged) -ne 0) { throw "the update failed: $(Get-Content (Join-Path $env:HYPERGATE_DIR 'update.log') -Raw)" }
if ((Get-InstalledVersion) -notmatch [regex]::Escape($New)) { throw "the install does not report v${New}: $(Get-InstalledVersion)" }
$r = Last-Result
if (-not $r.ok -or $r.version -ne $New) { throw "unexpected result: $($r | ConvertTo-Json)" }
if (Test-Path (Join-Path $env:HYPERGATE_DIR "updates\$New")) { throw 'the staged download was not cleaned up' }
if (-not (Test-Path (Join-Path $install 'hypergate.exe.WebView2\marker'))) { throw 'the WebView2 profile was lost' }
$reg = Get-ItemProperty HKCU:\Software\Hypergate
if ($reg.Version -ne $New) { throw "the registry still says v$($reg.Version)" }
Write-Host "ok: v$Old updated to v$New in place"

Get-Content (Join-Path $env:HYPERGATE_DIR 'update.log')
