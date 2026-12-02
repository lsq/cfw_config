<#
.SYNOPSIS
  Capture dedupe artifacts and per-request proxy debug logs.

.DESCRIPTION
  Writes everything under a timestamped debug-output directory:
    dedupe.log
    nodp-before/
    nodp-after/
    proxy-result.json
    proxy-requests.jsonl
    proxy-requests.summary.json
    proxy-debug.log
    config.snapshot.yaml
    githubProxy.snapshot.yaml

  Runner selection:
    auto  Prefer dist/cli.mjs, fall back to node_modules\.bin\tsx.cmd.
    dist  Use node dist/cli.mjs (recommended when tsx cannot start).
    tsx   Use node_modules\.bin\tsx.cmd against src/cli.ts.
    pnpm  Reproduce `pnpm dev` (may hit pnpm/tsx environment problems).

  -Build rebuilds dist before running. In auto mode a stale dist is reported
  with a warning so you can decide whether to rebuild.

.EXAMPLE
  pwsh -NoProfile -File .\scripts\debug-capture.ps1 -Action all

.EXAMPLE
  pwsh -NoProfile -File .\scripts\debug-capture.ps1 -Action proxy

.EXAMPLE
  pwsh -NoProfile -File .\scripts\debug-capture.ps1 -Action dedupe -GroupBy region
#>
[CmdletBinding()]
param(
  [ValidateSet('all', 'dedupe', 'proxy')]
  [string]$Action = 'all',

  [ValidateSet('', 'provider', 'region', 'type')]
  [string]$GroupBy = '',

  [string]$Config = 'config.yaml',
  [string]$GithubProxy = '',
  [string]$OutputDataDir = 'outputs',
  [string]$OutDir = '',
  [ValidateSet('auto', 'tsx', 'dist', 'pnpm')]
  [string]$Runner = 'auto',
  [switch]$Build,
  [switch]$UsePnpm
)

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$baseOutDir = if ([string]::IsNullOrWhiteSpace($OutDir)) {
  Join-Path $root 'debug-output'
} elseif ([IO.Path]::IsPathRooted($OutDir)) {
  $OutDir
} else {
  Join-Path $root $OutDir
}
$runDir = Join-Path ([IO.Path]::GetFullPath($baseOutDir)) $stamp
New-Item -ItemType Directory -Force -Path $runDir | Out-Null

$fetchLogger = Join-Path $PSScriptRoot 'debug-fetch-log.mjs'
if (-not (Test-Path -LiteralPath $fetchLogger)) {
  throw "Missing fetch logger: $fetchLogger"
}

$configPath = if ([IO.Path]::IsPathRooted($Config)) { $Config } else { Join-Path $root $Config }
$outputDataPath = if ([IO.Path]::IsPathRooted($OutputDataDir)) { $OutputDataDir } else { Join-Path $root $OutputDataDir }
$githubProxyPath = if ([string]::IsNullOrWhiteSpace($GithubProxy)) {
  ''
} elseif ([IO.Path]::IsPathRooted($GithubProxy)) {
  $GithubProxy
} else {
  Join-Path $root $GithubProxy
}

$tsx = Join-Path $root 'node_modules\.bin\tsx.cmd'
$distCli = Join-Path $root 'dist\cli.mjs'
$sourceCli = Join-Path $root 'src\cli.ts'
$envBackup = @{}

function Resolve-Runner {
  param([string]$Requested)

  if ($UsePnpm) { $Requested = 'pnpm' }

  if ($Requested -eq 'pnpm') {
    return @{ Kind = 'pnpm'; Command = 'pnpm'; Prefix = @('dev'); Label = 'pnpm dev' }
  }

  if ($Requested -eq 'tsx' -or ($Requested -eq 'auto' -and -not (Test-Path -LiteralPath $distCli))) {
    if (-not (Test-Path -LiteralPath $tsx)) {
      throw "Missing tsx executable: $tsx"
    }
    return @{ Kind = 'tsx'; Command = $tsx; Prefix = @($sourceCli); Label = $tsx }
  }

  if (-not (Test-Path -LiteralPath $distCli)) {
    throw "Missing built CLI: $distCli. Run with -Build first."
  }
  return @{ Kind = 'dist'; Command = 'node'; Prefix = @($distCli); Label = 'node dist/cli.mjs' }
}

function New-RunnerArgs {
  param([string[]]$CliArgs)

  return @($runnerSpec.Prefix) + $CliArgs
}

function Set-DebugEnv {
  param([hashtable]$Values)

  foreach ($key in $Values.Keys) {
    if (-not $envBackup.ContainsKey($key)) {
      $envBackup[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
    }
    [Environment]::SetEnvironmentVariable($key, $Values[$key], 'Process')
  }
}

function Restore-DebugEnv {
  foreach ($key in $envBackup.Keys) {
    [Environment]::SetEnvironmentVariable($key, $envBackup[$key], 'Process')
  }
  $envBackup.Clear()
}

function Convert-ToUtf8 {
  param([string]$Path)

  if (-not (Test-Path -LiteralPath $Path)) { return }

  try {
    $text = Get-Content -LiteralPath $Path -Raw -ErrorAction Stop
    if ($null -eq $text) { $text = '' }
    [IO.File]::WriteAllText($Path, $text, [Text.UTF8Encoding]::new($false))
  } catch {
    Write-Warning "Could not normalize encoding: $Path ($($_.Exception.Message))"
  }
}

function Copy-TreeIfExists {
  param(
    [string]$Source,
    [string]$Destination
  )

  if (Test-Path -LiteralPath $Source) {
    Copy-Item -LiteralPath $Source -Destination $Destination -Recurse -Force
    Write-Host "  saved: $Destination"
  } else {
    Write-Host "  skipped (not found): $Source"
  }
}

function Copy-FileIfExists {
  param(
    [string]$Source,
    [string]$Destination
  )

  if (Test-Path -LiteralPath $Source) {
    Copy-Item -LiteralPath $Source -Destination $Destination -Force
    Write-Host "  saved: $Destination"
  } else {
    Write-Host "  skipped (not found): $Source"
  }
}

function Get-LastExitCode {
  if ($null -eq $LASTEXITCODE) { return 0 }
  return $LASTEXITCODE
}

function Get-StaleSource {
  if (-not (Test-Path -LiteralPath $distCli)) { return $null }

  $distTime = (Get-Item -LiteralPath $distCli).LastWriteTimeUtc
  return Get-ChildItem -LiteralPath (Join-Path $root 'src') -Recurse -File -Filter *.ts |
    Where-Object { $_.LastWriteTimeUtc -gt $distTime } |
    Select-Object -First 1
}

function Invoke-Build {
  Write-Host "`n=== build ==="

  $buildLog = Join-Path $runDir 'build.log'
  & node (Join-Path $root 'scripts\run-with-rolldown-binding.mjs') (Join-Path $root 'node_modules\tsdown\dist\run.mjs') 2>&1 |
    Tee-Object -FilePath $buildLog
  $code = Get-LastExitCode
  Convert-ToUtf8 $buildLog

  if ($code -ne 0) {
    throw "build failed with code $code"
  }
}

function Invoke-Dedupe {
  Write-Host "`n=== dedupe ==="

  Set-DebugEnv @{
    CLASH_AGG_LOG = 'info'
    NODE_OPTIONS = $null
    DEBUG_FETCH_LOG = $null
    DEBUG_FETCH_SUMMARY = $null
    DEBUG_FETCH_STDERR = $null
    DEBUG_FETCH_LABEL = $null
  }

  Copy-TreeIfExists (Join-Path $outputDataPath 'nodp') (Join-Path $runDir 'nodp-before')

  $logPath = Join-Path $runDir 'dedupe.log'
  $cli = @('dedupe', '--config', $configPath)
  if ($GroupBy) { $cli += @('--group-by', $GroupBy) }
  $runnerArgs = New-RunnerArgs $cli

  & $runnerCommand @runnerArgs 2>&1 | Tee-Object -FilePath $logPath
  $code = Get-LastExitCode
  Convert-ToUtf8 $logPath

  Copy-TreeIfExists (Join-Path $outputDataPath 'nodp') (Join-Path $runDir 'nodp-after')

  if ($code -ne 0) {
    Write-Warning "dedupe exited with code $code"
  }
  return $code
}

function Invoke-Proxy {
  Write-Host "`n=== proxy ==="

  $importUrl = ([System.Uri]::new($fetchLogger)).AbsoluteUri
  $importOption = "--import=$importUrl"
  $nodeOptions = [Environment]::GetEnvironmentVariable('NODE_OPTIONS', 'Process')
  if ([string]::IsNullOrWhiteSpace($nodeOptions)) {
    $nodeOptions = $importOption
  } elseif ($nodeOptions -notmatch [regex]::Escape($importOption)) {
    $nodeOptions = "$nodeOptions $importOption"
  }

  $requestLog = Join-Path $runDir 'proxy-requests.jsonl'
  $summaryLog = Join-Path $runDir 'proxy-requests.summary.json'

  Set-DebugEnv @{
    CLASH_AGG_LOG = 'warn'
    NODE_OPTIONS = $nodeOptions
    DEBUG_FETCH_LOG = $requestLog
    DEBUG_FETCH_SUMMARY = $summaryLog
    DEBUG_FETCH_STDERR = '0'
    DEBUG_FETCH_LABEL = 'proxy'
  }

  if (Test-Path -LiteralPath $configPath) {
    $configExt = [IO.Path]::GetExtension($configPath)
    if ([string]::IsNullOrWhiteSpace($configExt)) { $configExt = '.yaml' }
    Copy-FileIfExists $configPath (Join-Path $runDir "config.snapshot$configExt")
  }

  $effectiveGithubProxy = if ($githubProxyPath) { $githubProxyPath } else { Join-Path $root 'githubProxy.yaml' }
  if (Test-Path -LiteralPath $effectiveGithubProxy) {
    $proxyExt = [IO.Path]::GetExtension($effectiveGithubProxy)
    if ([string]::IsNullOrWhiteSpace($proxyExt)) { $proxyExt = '.yaml' }
    Copy-FileIfExists $effectiveGithubProxy (Join-Path $runDir "githubProxy.snapshot$proxyExt")
  }

  $jsonPath = Join-Path $runDir 'proxy-result.json'
  $stderrPath = Join-Path $runDir 'proxy-debug.log'
  $cli = @('proxy', '--config', $configPath)
  if ($githubProxyPath) { $cli += @('--github-proxy', $githubProxyPath) }
  $cli += '--json'
  $runnerArgs = New-RunnerArgs $cli

  & $runnerCommand @runnerArgs 1> $jsonPath 2> $stderrPath
  $code = Get-LastExitCode
  Convert-ToUtf8 $jsonPath
  Convert-ToUtf8 $stderrPath

  if (Test-Path -LiteralPath $jsonPath) {
    try {
      $raw = Get-Content -LiteralPath $jsonPath -Raw
      if (-not [string]::IsNullOrWhiteSpace($raw)) {
        $list = $raw | ConvertFrom-Json
        Write-Host ("  ranked proxies: {0}" -f @($list).Count)
      }
    } catch {
      Write-Warning "proxy-result.json is not valid JSON: $($_.Exception.Message)"
    }
  }

  if (Test-Path -LiteralPath $summaryLog) {
    try {
      $summary = Get-Content -LiteralPath $summaryLog -Raw | ConvertFrom-Json
      Write-Host ("  requests: {0}, ok: {1}, failed: {2}, body: {3:N0} bytes" -f `
        $summary.total, $summary.ok, $summary.failed, $summary.bodyBytes)
    } catch {
      Write-Warning "proxy-requests.summary.json is not valid JSON: $($_.Exception.Message)"
    }
  }

  if ($code -ne 0) {
    Write-Warning "proxy exited with code $code"
  }
  return $code
}

$exitCode = 0

Push-Location $root
try {
  if ($Build) {
    Invoke-Build
  }

  $runnerSpec = Resolve-Runner $Runner
  $runnerCommand = $runnerSpec.Command
  $runnerLabel = $runnerSpec.Label

  if ($runnerSpec.Kind -eq 'dist' -and -not $Build) {
    $stale = Get-StaleSource
    if ($null -ne $stale) {
      Write-Warning "dist/cli.mjs is older than $($stale.FullName). Use -Build to refresh."
    }
  }

  $runInfo = [ordered]@{
    startedAt = (Get-Date).ToString('o')
    action = $Action
    groupBy = $GroupBy
    config = $configPath
    githubProxy = $githubProxyPath
    outputDataDir = $outputDataPath
    outDir = $runDir
    runnerKind = $runnerSpec.Kind
    runner = $runnerLabel
    built = [bool]$Build
    cwd = $root
    powershell = $PSVersionTable.PSVersion.ToString()
    node = $null
  }

  try {
    $runInfo.node = (& node --version 2>$null)
  } catch {
    $runInfo.node = $null
  }

  $runInfo | ConvertTo-Json -Depth 4 |
    Set-Content -LiteralPath (Join-Path $runDir 'run-info.json') -Encoding utf8

  Write-Host "debug output: $runDir"
  Write-Host "runner: $runnerLabel"

  if ($Action -in @('dedupe', 'all')) {
    $code = Invoke-Dedupe
    if ($code -ne 0) { $exitCode = $code }
  }

  if ($Action -in @('proxy', 'all')) {
    $code = Invoke-Proxy
    if ($code -ne 0) { $exitCode = $code }
  }
} finally {
  Restore-DebugEnv
  Pop-Location
}

Write-Host "`nfinished: $runDir"
Get-ChildItem -LiteralPath $runDir |
  Select-Object Name, Length |
  Format-Table -AutoSize

exit $exitCode
