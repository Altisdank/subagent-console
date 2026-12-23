<#
.SYNOPSIS
  Starts Subagent Console and opens it in your browser.

.DESCRIPTION
  Finds Node.js and starts the Subagent Console server from this folder. If
  Node.js is not installed, the built-in PowerShell mini server is used instead
  (fewer features, but nothing to install).

  Works in Windows PowerShell 5.1 and PowerShell 7+.

  This file must stay pure ASCII (Windows PowerShell 5.1 reads a script without
  a byte order mark in the ANSI code page). Swedish letters are written as
  \uXXXX escapes and decoded by the U function.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\subagent-console.ps1

.EXAMPLE
  .\Start-Subagent-Console.cmd -Port 5000 -NoOpen

.EXAMPLE
  .\Start-Subagent-Console.cmd -Lan
#>
[CmdletBinding()]
param(
    # TCP port. 0 = the default port; if it is busy the next free one is used.
    [int]$Port = 0,
    # Do not open the browser.
    [switch]$NoOpen,
    # Let other devices on the same network open the console (Node.js version only).
    [switch]$Lan,
    # Extra Claude config folder to read (the folder that contains "projects").
    [string]$ClaudeDir = '',
    # Use the built-in PowerShell mini server even when Node.js is installed.
    [switch]$Mini,
    [ValidateSet('auto', 'sv', 'en')][string]$Lang = 'auto'
)

$ErrorActionPreference = 'Stop'

# A locked-down PowerShell (AppLocker / App Control / company policy) only allows a small
# set of .NET types. Nothing below can work then, so say so clearly and stop.
# (Only operations that are allowed in ConstrainedLanguage mode are used here.)
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    $mode = $ExecutionContext.SessionState.LanguageMode
    Write-Host ''
    Write-Host ([regex]::Unescape('PowerShell \u00e4r l\u00e5st p\u00e5 den h\u00e4r datorn (spr\u00e5kl\u00e4ge: {0}), s\u00e5 Subagent Console kan inte startas h\u00e4rifr\u00e5n.') -f $mode)
    Write-Host ([regex]::Unescape('Har du Node.js? Starta d\u00e5 s\u00e5 h\u00e4r i st\u00e4llet:   node bin\\subagent-console.js'))
    Write-Host ''
    Write-Host ('PowerShell is locked down on this computer (language mode: {0}), so Subagent Console cannot be started from here.' -f $mode)
    Write-Host 'If you have Node.js, start it like this instead:   node bin\subagent-console.js'
    Write-Host ''
    exit 1
}

$MinNodeMajor = 18
# Where the Node.js server lives when package.json does not say (relative to this folder).
$EntryCandidates = @('bin/subagent-console.js', 'bin/cli.js', 'server/index.js', 'server.js')
$MiniScriptName = 'subagent-console-mini.ps1'

# ---------------------------------------------------------------- helpers ---

function U([string]$Text) { return [regex]::Unescape($Text) }

function Test-IsWindows {
    return ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
}

function Get-UiLang {
    if ($Lang -ne 'auto') { return $Lang }
    $names = @()
    try { $names += (Get-UICulture).Name } catch { }
    try { $names += (Get-Culture).Name } catch { }
    foreach ($n in $names) { if ($n -like 'sv*') { return 'sv' } }
    return 'en'
}

$UiLang = Get-UiLang
$Messages = @{
    oldnode = @{
        sv = 'Din Node.js ({0}) \u00e4r f\u00f6r gammal - version {1} eller nyare beh\u00f6vs. Jag k\u00f6r den inbyggda miniversionen i st\u00e4llet.'
        en = 'Your Node.js ({0}) is too old - version {1} or newer is needed. Using the built-in mini version instead.'
    }
    noentry = @{
        sv = 'Hittar inte serverns startfil i {0}. \u00c4r hela mappen uppackad? Jag k\u00f6r den inbyggda miniversionen i st\u00e4llet.'
        en = 'The server start file was not found in {0}. Was the whole folder unpacked? Using the built-in mini version instead.'
    }
    nomini  = @{
        sv = 'Hittar varken Node.js eller den inbyggda miniversionen ({0}).'
        en = 'Neither Node.js nor the built-in mini version ({0}) was found.'
    }
    lanmini = @{
        sv = '-Lan fungerar bara med Node.js. Miniversionen g\u00e5r bara att n\u00e5 fr\u00e5n den h\u00e4r datorn.'
        en = '-Lan only works with Node.js. The mini version can only be reached from this computer.'
    }
}

function Say([string]$Id, [object[]]$FormatArgs = @()) {
    $template = U $Messages[$Id][$UiLang]
    if ($FormatArgs.Count -gt 0) { return ($template -f $FormatArgs) }
    return $template
}

function Show-NodeHelp {
    # Always shown in both languages.
    $lines = @(
        'Hittar inte Node.js p\u00e5 datorn. Ingen fara - jag k\u00f6r den enklare inbyggda versionen i st\u00e4llet.'
        'Vill du ha fullversionen (snabbare, uppdateras direkt)? Installera Node.js s\u00e5 h\u00e4r och starta sedan om:'
        '    winget install OpenJS.NodeJS.LTS'
        'eller ladda ner "LTS" fr\u00e5n https://nodejs.org och klicka dig igenom installationen.'
        ''
        'Node.js was not found on this computer. No problem - using the simpler built-in version instead.'
        'Want the full version (faster, live updates)? Install Node.js like this, then start again:'
        '    winget install OpenJS.NodeJS.LTS'
        'or download "LTS" from https://nodejs.org and click through the installer.'
    )
    Write-Host ''
    foreach ($line in $lines) { Write-Host (U $line) -ForegroundColor Yellow }
    Write-Host ''
}

function Find-Node {
    # 1. node on PATH
    $command = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($command) { return $command.Path }
    if (-not (Test-IsWindows)) { return $null }
    # 2. A freshly installed Node.js is not on the PATH of windows that were already
    #    open, so also look at the PATH stored in the registry and the usual folders.
    $dirs = @()
    foreach ($scope in @('Machine', 'User')) {
        $value = [System.Environment]::GetEnvironmentVariable('Path', $scope)
        if ($value) { $dirs += $value.Split(';') }
    }
    if ($env:ProgramFiles) { $dirs += (Join-Path $env:ProgramFiles 'nodejs') }
    if (${env:ProgramFiles(x86)}) { $dirs += (Join-Path ${env:ProgramFiles(x86)} 'nodejs') }
    if ($env:LOCALAPPDATA) { $dirs += (Join-Path $env:LOCALAPPDATA 'Programs\nodejs') }
    if ($env:NVM_SYMLINK) { $dirs += $env:NVM_SYMLINK }
    if ($env:USERPROFILE) { $dirs += (Join-Path $env:USERPROFILE 'scoop\apps\nodejs-lts\current') }
    foreach ($dir in $dirs) {
        if (-not $dir) { continue }
        try {
            $exe = Join-Path ([System.Environment]::ExpandEnvironmentVariables($dir.Trim('"'))) 'node.exe'
            if (Test-Path -LiteralPath $exe -PathType Leaf) { return $exe }
        } catch { }
    }
    return $null
}

function Get-NodeVersion([string]$NodePath) {
    # Returns @{ Text = 'v22.1.0'; Major = 22 } or $null.
    try {
        $out = & $NodePath --version
        $versionText = ([string]($out | Select-Object -First 1)).Trim()
        if ($versionText -match '^v(\d+)\.') { return @{ Text = $versionText; Major = [int]$Matches[1] } }
    } catch { }
    return $null
}

function Find-NodeEntry([string]$Root) {
    # package.json "bin" (string or first entry) or "main"; otherwise well-known names.
    # Returns the full path of the start file, or $null.
    $candidates = @()
    $packageJson = Join-Path $Root 'package.json'
    if (Test-Path -LiteralPath $packageJson -PathType Leaf) {
        try {
            $package = Get-Content -LiteralPath $packageJson -Raw -Encoding UTF8 | ConvertFrom-Json
            $names = @($package.PSObject.Properties | ForEach-Object { $_.Name })
            if ($names -contains 'bin') {
                if ($package.bin -is [string]) { $candidates += $package.bin }
                else { foreach ($p in @($package.bin.PSObject.Properties)) { $candidates += [string]$p.Value } }
            }
            if ($names -contains 'main') { $candidates += [string]$package.main }
        } catch { }
    }
    $candidates += $EntryCandidates
    foreach ($candidate in $candidates) {
        if (-not $candidate) { continue }
        $relative = $candidate.Replace('\', '/')
        if ($relative.StartsWith('./', [System.StringComparison]::Ordinal)) { $relative = $relative.Substring(2) }
        if ($relative.Contains('..') -or $relative.StartsWith('/', [System.StringComparison]::Ordinal) -or $relative.Contains(':')) { continue }
        $full = Join-Path $Root ($relative.Replace('/', [System.IO.Path]::DirectorySeparatorChar))
        if (Test-Path -LiteralPath $full -PathType Leaf) { return $full }
    }
    return $null
}

# ------------------------------------------------------------------- main ---

$Root = $PSScriptRoot
$miniScript = Join-Path $Root $MiniScriptName

# 1. Which engine?
$nodePath = $null
$entry = $null
if (-not $Mini) {
    $nodePath = Find-Node
    if (-not $nodePath) {
        Show-NodeHelp
    } else {
        $nodeVersion = Get-NodeVersion $nodePath
        if (-not $nodeVersion -or $nodeVersion.Major -lt $MinNodeMajor) {
            $shown = '?'
            if ($nodeVersion) { $shown = $nodeVersion.Text }
            Write-Host (Say 'oldnode' @($shown, $MinNodeMajor)) -ForegroundColor Yellow
            $nodePath = $null
        } else {
            $entry = Find-NodeEntry $Root
            if (-not $entry) {
                Write-Host (Say 'noentry' @($Root)) -ForegroundColor Yellow
                $nodePath = $null
            }
        }
    }
}

# 2a. Node.js server. It runs in this window until it is closed or Ctrl+C is pressed.
#     The server itself picks a free port, notices an already running console,
#     prints the address and opens the browser.
if ($nodePath) {
    $serverArgs = @($entry)
    if ($Port -gt 0) { $serverArgs += @('--port', [string]$Port) }
    if ($NoOpen) { $serverArgs += '--no-open' }
    if ($Lan) { $serverArgs += '--lan' }
    # (a folder path must not end with a backslash: it would swallow the closing quote)
    if ($ClaudeDir) { $serverArgs += @('--root', $ClaudeDir.TrimEnd('\', '/')) }
    $serverArgs += @('--lang', $UiLang)
    & $nodePath @serverArgs
    exit $LASTEXITCODE
}

# 2b. Built-in mini server (runs inside this PowerShell until Ctrl+C).
if (-not (Test-Path -LiteralPath $miniScript -PathType Leaf)) {
    Write-Host (Say 'nomini' @($miniScript)) -ForegroundColor Red
    exit 1
}
if ($Lan) { Write-Host (Say 'lanmini') -ForegroundColor Yellow }
$miniArgs = @{ Lang = $UiLang }
if ($Port -gt 0) { $miniArgs['Port'] = $Port }
if ($NoOpen) { $miniArgs['NoOpen'] = $true }
if ($ClaudeDir) { $miniArgs['ClaudeDir'] = @($ClaudeDir) }
$global:LASTEXITCODE = 0
& $miniScript @miniArgs
exit $LASTEXITCODE
