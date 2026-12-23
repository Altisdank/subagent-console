<#
.SYNOPSIS
  Starts Subagent Console for Claude and opens it in your browser.

.DESCRIPTION
  Finds Node.js and starts the server in the "app" folder. If Node.js is not
  installed, the built-in PowerShell mini server is used instead (nothing to
  install, updates a little more slowly).

  With -EnableThinking it instead turns on the Claude Code setting that saves
  what Claude and its subagents think, so the console can show it. It says what
  it will change and asks first.

  Works in Windows PowerShell 5.1 and PowerShell 7+.

  This file must stay pure ASCII (Windows PowerShell 5.1 reads a script without
  a byte order mark in the ANSI code page).

.EXAMPLE
  .\Start-Subagent-Console.cmd

.EXAMPLE
  .\Start-Subagent-Console.cmd -Port 5000 -NoOpen

.EXAMPLE
  .\Start-Subagent-Console.cmd -EnableThinking
#>
[CmdletBinding()]
param(
    # TCP port. 0 = the default port; if it is busy the next free one is used.
    [int]$Port = 0,
    # Do not open it, only show the address.
    [switch]$NoOpen,
    # Open an ordinary browser tab instead of a window of its own.
    [switch]$Tab,
    # Let other devices on the same network open the console (Node.js version only).
    [switch]$Lan,
    # Extra Claude config folder to read (the folder that contains "projects").
    # With -EnableThinking: the folder whose settings.json is changed.
    [string]$ClaudeDir = '',
    # Use the built-in PowerShell mini server even when Node.js is installed.
    [switch]$Mini,
    # Save the thinking of new Claude Code sessions, then stop. Asks before it changes anything.
    [switch]$EnableThinking
)

$ErrorActionPreference = 'Stop'

# A locked-down PowerShell (AppLocker / App Control / company policy) only allows a small
# set of .NET types. Nothing below can work then, so say so clearly and stop.
# (Only operations that are allowed in ConstrainedLanguage mode are used here.)
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    $mode = $ExecutionContext.SessionState.LanguageMode
    Write-Host ''
    Write-Host ('PowerShell is locked down on this computer (language mode: {0}), so Subagent Console for Claude cannot be started from here.' -f $mode)
    Write-Host 'If you have Node.js, start it like this instead:   node app\cli.mjs'
    Write-Host ''
    exit 1
}

$MinNode = @(18, 3)
$Entry = Join-Path (Join-Path $PSScriptRoot 'app') 'cli.mjs'
$MiniScript = Join-Path $PSScriptRoot 'subagent-console-mini.ps1'
# A full path: .NET and PowerShell do not agree on what a relative one starts from.
if ($ClaudeDir) { $ClaudeDir = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($ClaudeDir) }

# ---------------------------------------------------------------- helpers ---

function Test-IsWindows {
    return ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
}

function Show-Missing([string]$File) {
    Write-Host ($File + ' was not found. Was the whole folder unpacked?') -ForegroundColor Red
}

function Show-NodeHelp {
    Write-Host ''
    Write-Host 'Node.js was not found on this computer. No problem, using the built-in mini version instead.' -ForegroundColor Yellow
    Write-Host 'Want the full version? It is faster and shows updates right away. Install Node.js like this, then start again:' -ForegroundColor Yellow
    Write-Host '    winget install OpenJS.NodeJS.LTS' -ForegroundColor Yellow
    Write-Host 'or download "LTS" from https://nodejs.org and click through the installer.' -ForegroundColor Yellow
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
    # Returns @{ Text = 'v22.1.0'; Ok = $true } or $null.
    try {
        $out = & $NodePath --version
        $versionText = ([string]($out | Select-Object -First 1)).Trim()
        if ($versionText -match '^v(\d+)\.(\d+)') {
            $major = [int]$Matches[1]; $minor = [int]$Matches[2]
            return @{ Text = $versionText; Ok = ($major -gt $MinNode[0] -or ($major -eq $MinNode[0] -and $minor -ge $MinNode[1])) }
        }
    } catch { }
    return $null
}

function Set-WindowPlace {
    # Where the window opens the first time: narrow and full height, at the right edge of the screen, so
    # that it stands beside Claude. After that it opens where it was closed.
    if ($env:SUBAGENT_CONSOLE_PLACE -or -not (Test-IsWindows)) { return }
    try {
        Add-Type -AssemblyName System.Windows.Forms
        $all = [System.Windows.Forms.SystemInformation]::VirtualScreen
        $env:SUBAGENT_CONSOLE_SCREEN = '{0},{1},{2},{3}' -f $all.X, $all.Y, $all.Width, $all.Height
        $area = [System.Windows.Forms.Screen]::PrimaryScreen.WorkingArea
        $width = [Math]::Min(460, $area.Width)
        $env:SUBAGENT_CONSOLE_PLACE = '{0},{1},{2},{3}' -f $width, $area.Height, ($area.Right - $width), $area.Top
    } catch { }
}

# --------------------------------------------------------------- thinking ---

function Find-TopLevelValue([string]$Json, [string]$Key) {
    # Finds a key of the outermost { }. Returns @{ Open; Start; Length; Empty }: Open = position
    # just after the "{", Start/Length = the value of the key (Start -1: no such key).
    # Throws on what ConvertFrom-Json lets through although it is not JSON.
    $result = @{ Open = -1; Start = -1; Length = 0; Empty = $true }
    $depth = 0; $name = $null; $valueStart = -1; $previous = ''; $i = 0
    while ($i -lt $Json.Length) {
        $ch = [string]$Json[$i]
        $next = $i + 1
        if ($ch -eq '"') {
            while ($next -lt $Json.Length -and $Json[$next] -ne '"') { if ($Json[$next] -eq '\') { $next++ }; $next++ }
            $next++
            if ($depth -eq 1 -and $null -eq $name) { $name = $Json.Substring($i, $next - $i); $result.Empty = $false }
        } elseif ($ch -eq "'" -or $ch -eq '/') {
            throw 'comments and single quotes are not JSON'
        } elseif ($ch -eq '{' -or $ch -eq '[') {
            $depth++
            if ($depth -eq 1) { $result.Open = $next }
        } elseif ($depth -eq 1 -and $ch -eq ':') {
            $valueStart = $next
        } elseif ($ch -eq '}' -or $ch -eq ']' -or $ch -eq ',') {
            if ($previous -eq ',') { throw 'misplaced comma' }
            if ($depth -eq 1 -and $null -ne $name) {
                if ((ConvertFrom-Json ('{"name":' + $name + '}')).name -ceq $Key) {
                    $raw = $Json.Substring($valueStart, $i - $valueStart)
                    $result.Start = $valueStart + ($raw.Length - $raw.TrimStart().Length)
                    $result.Length = $raw.Trim().Length
                }
                $name = $null
            }
            if ($ch -ne ',') { $depth-- }
        }
        if ($ch.Trim()) { $previous = $ch }
        $i = $next
    }
    return $result
}

function Add-ThinkingSetting([string]$Json) {
    # Returns the text with showThinkingSummaries on and every other character as it was.
    # Throws when the text is not a JSON object.
    $newLine = "`n"
    if ($Json.Contains("`r`n")) { $newLine = "`r`n" }
    if (-not $Json.Trim()) { return '{' + $newLine + '  "showThinkingSummaries": true' + $newLine + '}' + $newLine }
    if (-not $Json.Trim().StartsWith('{', [System.StringComparison]::Ordinal)) { throw 'not a JSON object' }
    [void](ConvertFrom-Json $Json)
    $found = Find-TopLevelValue $Json 'showThinkingSummaries'
    if ($found.Start -ge 0) {
        $new = $Json.Substring(0, $found.Start) + 'true' + $Json.Substring($found.Start + $found.Length)
    } else {
        $rest = $Json.Substring($found.Open)
        $lead = ''
        if ($rest -match '^\s*') { $lead = $Matches[0] }          # line break and indent before the first setting
        if ($found.Empty) { $new = $Json.Substring(0, $found.Open) + $newLine + '  "showThinkingSummaries": true' + $newLine + $rest.TrimStart() }
        elseif ($lead.Contains("`n")) { $new = $Json.Substring(0, $found.Open) + $lead + '"showThinkingSummaries": true,' + $rest }
        else { $new = $Json.Substring(0, $found.Open) + $lead + '"showThinkingSummaries": true, ' + $rest.TrimStart() }
    }
    if ((ConvertFrom-Json $new).showThinkingSummaries -ne $true) { throw 'could not add the setting' }
    return $new
}

function Enable-Thinking {
    # Returns the exit code.
    $dir = $ClaudeDir
    if (-not $dir) { $dir = $env:CLAUDE_CONFIG_DIR }
    if (-not $dir) {
        # Claude Code uses %USERPROFILE%. $HOME can be another (network) drive on company computers.
        $userHome = $HOME
        if ((Test-IsWindows) -and $env:USERPROFILE) { $userHome = $env:USERPROFILE }
        $dir = Join-Path $userHome '.claude'
    }
    $file = Join-Path $dir 'settings.json'
    $exists = Test-Path -LiteralPath $file
    $before = New-Object byte[] 0
    try {
        if ($exists) { $before = [System.IO.File]::ReadAllBytes($file) }
        # strict UTF-8: a file in another encoding is refused instead of damaged
        $text = (New-Object System.Text.UTF8Encoding $false, $true).GetString($before).TrimStart([char]0xFEFF)
        $new = Add-ThinkingSetting $text
    } catch {
        Write-Host ('The file ' + $file + ' cannot be read as JSON, so I leave it alone. Nothing was changed.') -ForegroundColor Red
        return 1
    }
    if ($new -ceq $text) { Write-Host ('It is already on in ' + $file + '. Nothing was changed.') -ForegroundColor Green; return 0 }

    Write-Host ''
    Write-Host 'Claude Code can save a short summary of what Claude and its subagents think. Subagent Console then shows it.'
    Write-Host 'To turn that on I change one single setting in the file'
    Write-Host ''
    Write-Host ('    ' + $file)
    Write-Host ''
    Write-Host '    "showThinkingSummaries": true'
    Write-Host ''
    Write-Host 'The rest of the file is left alone. If the file already exists I first save a copy of it in the same folder.'
    Write-Host ''
    $answer = ''
    try { $answer = Read-Host 'Make the change? (Y/N)' } catch { }
    if ("$answer".Trim() -notmatch '^(y|yes)$') { Write-Host 'OK, nothing was changed.'; return 0 }

    $now = New-Object byte[] 0
    if (Test-Path -LiteralPath $file) { $now = [System.IO.File]::ReadAllBytes($file) }
    if ([System.Convert]::ToBase64String($now) -cne [System.Convert]::ToBase64String($before)) {
        Write-Host ('Another program changed the file ' + $file + ' in the meantime. Nothing was changed from here. Run the command again.') -ForegroundColor Red
        return 1
    }
    try {
        if ($exists) {
            $backup = $file + '.backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
            [System.IO.File]::Copy($file, $backup)
            Write-Host ('Copy of the old file: ' + $backup)
        } else { [void](New-Item -ItemType Directory -Path $dir -Force) }
        [System.IO.File]::WriteAllText($file, $new, (New-Object System.Text.UTF8Encoding $false))
    } catch {
        Write-Host ('Could not save the setting: ' + $_.Exception.GetBaseException().Message) -ForegroundColor Red
        return 1
    }
    Write-Host 'Done! It applies to sessions you start from now on. Old logs are not affected.' -ForegroundColor Green
    Write-Host 'The summaries are in English. For subagents in workflows, and some others, only how long they thought is still shown.' -ForegroundColor Green
    return 0
}

# ------------------------------------------------------------------- main ---

if ($EnableThinking) { exit (Enable-Thinking) }

# Keeps this folder in use for as long as the console runs: Windows then refuses to let the
# installer replace it under a running server.
[System.Environment]::CurrentDirectory = $PSScriptRoot

if (-not $NoOpen -and -not $Tab) { Set-WindowPlace }

# 1. Which engine?
$nodePath = $null
if (-not $Mini) {
    $nodePath = Find-Node
    if (-not $nodePath) {
        Show-NodeHelp
    } else {
        $nodeVersion = Get-NodeVersion $nodePath
        if (-not $nodeVersion -or -not $nodeVersion.Ok) {
            $shown = '?'
            if ($nodeVersion) { $shown = $nodeVersion.Text }
            Write-Host ('Your Node.js (' + $shown + ') is too old, version ' + ($MinNode -join '.') + ' or newer is needed. Using the built-in mini version instead.') -ForegroundColor Yellow
            $nodePath = $null
        }
    }
}

# 2a. Node.js server. It runs in this window until it is closed or Ctrl+C is pressed.
#     The server itself picks a free port, notices an already running console,
#     prints the address and opens the window.
if ($nodePath) {
    if (-not (Test-Path -LiteralPath $Entry -PathType Leaf)) {
        Show-Missing $Entry
        exit 1
    }
    $serverArgs = @($Entry)
    if ($Port -gt 0) { $serverArgs += @('--port', [string]$Port) }
    if ($NoOpen) { $serverArgs += '--no-open' }
    if ($Tab) { $serverArgs += '--tab' }
    if ($Lan) { $serverArgs += '--lan' }
    # (a folder path must not end with a backslash: it would swallow the closing quote)
    if ($ClaudeDir) { $serverArgs += @('--root', $ClaudeDir.TrimEnd('\', '/')) }
    & $nodePath @serverArgs
    exit $LASTEXITCODE
}

# 2b. Built-in mini server (runs inside this PowerShell until Ctrl+C).
if (-not (Test-Path -LiteralPath $MiniScript -PathType Leaf)) {
    Show-Missing $MiniScript
    exit 1
}
if ($Lan) { Write-Host '-Lan only works with Node.js. The mini version can only be reached from this computer.' -ForegroundColor Yellow }
$miniArgs = @{}
if ($Port -gt 0) { $miniArgs['Port'] = $Port }
if ($NoOpen) { $miniArgs['NoOpen'] = $true }
if ($Tab) { $miniArgs['Tab'] = $true }
if ($ClaudeDir) { $miniArgs['ClaudeDir'] = @($ClaudeDir) }
$global:LASTEXITCODE = 0
& $MiniScript @miniArgs
exit $LASTEXITCODE
