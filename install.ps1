# Forge installer for Windows. Downloads the engine (forge-core) of the latest release, checks it against SHA256SUMS and
# runs its setup, which asks what else you want: the app, the forge command, the agents. Forge-setup.exe, in the same
# release, does it with windows instead.
#
#   irm https://raw.githubusercontent.com/lucasbatiiista/forge/main/install.ps1 | iex
#
# $env:FORGE_VERSION       a given release instead of the latest
# $env:FORGE_INSTALL_DIR   where to install (default %LOCALAPPDATA%\Programs\Forge)
# $env:FORGE_SETUP         what to install, without questions: '--yes', or '--app --no-terminal --agents=claude-code'
# A private repository is reached through the GitHub CLI sign-in (`gh auth login`).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$repo = if ($env:FORGE_REPO) { $env:FORGE_REPO } else { 'lucasbatiiista/forge' }
$version = $env:FORGE_VERSION
$asset = 'forge-core-windows-x64.exe'
$tag = if ($version) { "v$version" } else { '' }
$base = if ($version) { "https://github.com/$repo/releases/download/$tag" } else { "https://github.com/$repo/releases/latest/download" }
if ($env:FORGE_DOWNLOAD_BASE) { $base = $env:FORGE_DOWNLOAD_BASE }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("forge-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  Write-Host "Downloading Forge's engine $version..."
  $program = Join-Path $tmp $asset
  $sums = Join-Path $tmp 'SHA256SUMS'
  try {
    Invoke-WebRequest "$base/$asset" -OutFile $program -UseBasicParsing
    Invoke-WebRequest "$base/SHA256SUMS" -OutFile $sums -UseBasicParsing
  } catch {
    if (Get-Command gh -ErrorAction SilentlyContinue) {
      $ghArgs = @('release', 'download') + $(if ($tag) { @($tag) } else { @() }) + @('--repo', $repo, '--pattern', $asset, '--pattern', 'SHA256SUMS', '--dir', $tmp, '--clobber')
      & gh @ghArgs
      if ($LASTEXITCODE -ne 0) { throw "could not download the release from $repo" }
    } else {
      throw "could not download $asset from $repo (if the repository is private, sign in with 'gh auth login' first)"
    }
  }

  $want = (Get-Content $sums | Where-Object { ($_ -split '\s+')[1] -eq $asset } | ForEach-Object { ($_ -split '\s+')[0] })
  $got = (Get-FileHash $program -Algorithm SHA256).Hash.ToLower()
  if (-not $want -or $want -ne $got) { throw "$asset does not match SHA256SUMS; nothing was installed" }

  $choices = @(if ($env:FORGE_SETUP) { $env:FORGE_SETUP -split '\s+' })
  & $program setup @choices
  if ($LASTEXITCODE -ne 0) { throw 'Forge was not installed; the lines above say why' }
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
