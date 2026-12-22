# Forge installer for Windows (D193). Downloads the latest release (or $env:FORGE_VERSION) of the Windows binary,
# checks it against SHA256SUMS, installs it as %LOCALAPPDATA%\Programs\forge\forge.exe and adds that folder to the
# user's PATH, then registers the forge MCP server with the agents found ($env:FORGE_NO_MCP=1 skips it, D194).
#
#   irm https://raw.githubusercontent.com/lucasbatiiista/forge/main/install.ps1 | iex
#
# A private repository is reached through the GitHub CLI sign-in (`gh auth login`).
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$repo = if ($env:FORGE_REPO) { $env:FORGE_REPO } else { 'lucasbatiiista/forge' }
$dir = if ($env:FORGE_INSTALL_DIR) { $env:FORGE_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Programs\forge' }
$version = $env:FORGE_VERSION
$asset = 'forge-windows-x64.exe'
$tag = if ($version) { "core-v$version" } else { '' }
$base = if ($version) { "https://github.com/$repo/releases/download/$tag" } else { "https://github.com/$repo/releases/latest/download" }
if ($env:FORGE_DOWNLOAD_BASE) { $base = $env:FORGE_DOWNLOAD_BASE }

$tmp = Join-Path ([IO.Path]::GetTempPath()) ("forge-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $tmp | Out-Null
try {
  Write-Host "Downloading $asset $version..."
  try {
    Invoke-WebRequest "$base/$asset" -OutFile (Join-Path $tmp $asset) -UseBasicParsing
    Invoke-WebRequest "$base/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS') -UseBasicParsing
  } catch {
    if (Get-Command gh -ErrorAction SilentlyContinue) {
      $ghArgs = @('release', 'download') + $(if ($tag) { @($tag) } else { @() }) + @('--repo', $repo, '--pattern', $asset, '--pattern', 'SHA256SUMS', '--dir', $tmp, '--clobber')
      & gh @ghArgs
      if ($LASTEXITCODE -ne 0) { throw "could not download the release from $repo" }
    } else {
      throw "could not download $asset from $repo (if the repository is private, sign in with 'gh auth login' first)"
    }
  }

  $want = (Get-Content (Join-Path $tmp 'SHA256SUMS') | Where-Object { ($_ -split '\s+')[1] -eq $asset } | ForEach-Object { ($_ -split '\s+')[0] })
  $got = (Get-FileHash (Join-Path $tmp $asset) -Algorithm SHA256).Hash.ToLower()
  if (-not $want -or $want -ne $got) { throw "$asset does not match SHA256SUMS; nothing was installed" }

  New-Item -ItemType Directory -Force -Path $dir | Out-Null
  $target = Join-Path $dir 'forge.exe'
  if (Test-Path $target) {
    # a running forge.exe cannot be replaced, but it can be renamed
    Remove-Item "$target.old" -Force -ErrorAction SilentlyContinue
    Rename-Item $target 'forge.exe.old'
  }
  Move-Item (Join-Path $tmp $asset) $target

  $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (($userPath -split ';') -contains $dir)) {
    [Environment]::SetEnvironmentVariable('Path', ($(if ($userPath) { "$userPath;" } else { '' }) + $dir), 'User')
    Write-Host "Added $dir to your PATH (open a new terminal to use it)."
  }
  Write-Host "Installed forge $(& $target --version) in $target"
  # register the forge MCP server with the agents found here (Claude Code, Codex, OpenCode...); FORGE_NO_MCP=1 skips it
  if ($env:FORGE_NO_MCP -ne '1') {
    Write-Host 'Registering the forge MCP server with your agents...'
    & $target mcp install
    if ($LASTEXITCODE -ne 0) { Write-Host 'Could not register the MCP server; run `forge mcp install` later.' }
  }
  Write-Host 'Start it with:  forge ui     -  update later with:  forge update'
} finally {
  Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
}
