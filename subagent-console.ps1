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
  a byte order mark in the ANSI code page). Swedish letters are written as
  \uXXXX escapes and decoded by the U function.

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
    # Do not open the browser.
    [switch]$NoOpen,
    # Let other devices on the same network open the console (Node.js version only).
    [switch]$Lan,
    # Extra Claude config folder to read (the folder that contains "projects").
    # With -EnableThinking: the folder whose settings.json is changed.
    [string]$ClaudeDir = '',
    # Use the built-in PowerShell mini server even when Node.js is installed.
    [switch]$Mini,
    # Save the thinking of new Claude Code sessions, then stop. Asks before it changes anything.
    [switch]$EnableThinking,
    # sv/en also become the language of the page; auto = follow Windows for the text in this
    # window and leave the page at its own default.
    [ValidateSet('auto', 'sv', 'en')][string]$Lang = 'auto'
)

$ErrorActionPreference = 'Stop'

# A locked-down PowerShell (AppLocker / App Control / company policy) only allows a small
# set of .NET types. Nothing below can work then, so say so clearly and stop.
# (Only operations that are allowed in ConstrainedLanguage mode are used here.)
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    $mode = $ExecutionContext.SessionState.LanguageMode
    Write-Host ''
    Write-Host ([regex]::Unescape('PowerShell \u00e4r l\u00e5st p\u00e5 den h\u00e4r datorn (spr\u00e5kl\u00e4ge: {0}), s\u00e5 Subagent Console for Claude kan inte startas h\u00e4rifr\u00e5n.') -f $mode)
    Write-Host ([regex]::Unescape('Har du Node.js? Starta d\u00e5 s\u00e5 h\u00e4r i st\u00e4llet:   node app\\cli.mjs'))
    Write-Host ''
    Write-Host ('PowerShell is locked down on this computer (language mode: {0}), so Subagent Console for Claude cannot be started from here.' -f $mode)
    Write-Host 'If you have Node.js, start it like this instead:   node app\cli.mjs'
    Write-Host ''
    exit 1
}

$MinNode = @(18, 3)
$Entry = Join-Path (Join-Path $PSScriptRoot 'app') 'cli.mjs'
$MiniScript = Join-Path $PSScriptRoot 'subagent-console-mini.ps1'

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
    oldnode    = @{
        sv = 'Din Node.js ({0}) \u00e4r f\u00f6r gammal, version {1} eller nyare beh\u00f6vs. Jag k\u00f6r den inbyggda miniversionen i st\u00e4llet.'
        en = 'Your Node.js ({0}) is too old, version {1} or newer is needed. Using the built-in mini version instead.'
    }
    noentry    = @{
        sv = 'Hittar inte {0}. \u00c4r hela mappen uppackad?'
        en = '{0} was not found. Was the whole folder unpacked?'
    }
    lanmini    = @{
        sv = '-Lan fungerar bara med Node.js. Miniversionen g\u00e5r bara att n\u00e5 fr\u00e5n den h\u00e4r datorn.'
        en = '-Lan only works with Node.js. The mini version can only be reached from this computer.'
    }
    thinkplan  = @{
        sv = 'Claude Code kan spara en kort sammanfattning av vad Claude och subagenterna t\u00e4nker. D\u00e5 syns den i Subagent Console.\nF\u00f6r att sl\u00e5 p\u00e5 det \u00e4ndrar jag en enda inst\u00e4llning i filen\n\n    {0}\n\n    "showThinkingSummaries": true\n\nResten av filen l\u00e4mnas or\u00f6rd. Finns filen redan sparar jag f\u00f6rst en kopia av den i samma mapp.'
        en = 'Claude Code can save a short summary of what Claude and its subagents think. Subagent Console then shows it.\nTo turn that on I change one single setting in the file\n\n    {0}\n\n    "showThinkingSummaries": true\n\nThe rest of the file is left alone. If the file already exists I first save a copy of it in the same folder.'
    }
    thinkask   = @{ sv = 'Vill du g\u00f6ra \u00e4ndringen? (J/N)'; en = 'Make the change? (Y/N)' }
    thinkno    = @{ sv = 'Okej, inget \u00e4ndrades.'; en = 'OK, nothing was changed.' }
    thinkon    = @{ sv = 'Det \u00e4r redan p\u00e5slaget i {0}. Inget \u00e4ndrades.'; en = 'It is already on in {0}. Nothing was changed.' }
    thinkbad   = @{
        sv = 'Filen {0} g\u00e5r inte att l\u00e4sa som JSON, s\u00e5 jag r\u00f6r den inte. Inget \u00e4ndrades.'
        en = 'The file {0} cannot be read as JSON, so I leave it alone. Nothing was changed.'
    }
    thinkmoved = @{
        sv = 'Filen {0} \u00e4ndrades av n\u00e5got annat program under tiden. Inget \u00e4ndrades h\u00e4rifr\u00e5n. K\u00f6r kommandot igen.'
        en = 'Another program changed the file {0} in the meantime. Nothing was changed from here. Run the command again.'
    }
    thinkcopy  = @{ sv = 'Kopia av den gamla filen: {0}'; en = 'Copy of the old file: {0}' }
    thinkdone  = @{
        sv = 'Klart! Det g\u00e4ller sessioner som du startar fr\u00e5n och med nu. Gamla loggar p\u00e5verkas inte.\nSammanfattningarna \u00e4r p\u00e5 engelska. F\u00f6r subagenter i arbetsfl\u00f6den, och en del andra, syns fortfarande bara hur l\u00e4nge de t\u00e4nkte.'
        en = 'Done! It applies to sessions you start from now on. Old logs are not affected.\nThe summaries are in English. For subagents in workflows, and some others, only how long they thought is still shown.'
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
        'Hittar inte Node.js p\u00e5 datorn. Det g\u00f6r inget, jag k\u00f6r den inbyggda miniversionen i st\u00e4llet.'
        'Vill du ha den vanliga versionen (snabbare, uppdateras direkt)? Installera Node.js s\u00e5 h\u00e4r och starta sedan igen:'
        '    winget install OpenJS.NodeJS.LTS'
        'eller ladda ner "LTS" fr\u00e5n https://nodejs.org och klicka dig igenom installationen.'
        ''
        'Node.js was not found on this computer. No problem, using the built-in mini version instead.'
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
        Write-Host (Say 'thinkbad' @($file)) -ForegroundColor Red
        return 1
    }
    if ($new -ceq $text) { Write-Host (Say 'thinkon' @($file)) -ForegroundColor Green; return 0 }

    Write-Host ''
    Write-Host (Say 'thinkplan' @($file))
    Write-Host ''
    $answer = ''
    try { $answer = Read-Host (Say 'thinkask') } catch { }
    if ("$answer".Trim() -notmatch '^(j|ja|y|yes)$') { Write-Host (Say 'thinkno'); return 0 }

    $now = New-Object byte[] 0
    if (Test-Path -LiteralPath $file) { $now = [System.IO.File]::ReadAllBytes($file) }
    if ([System.Convert]::ToBase64String($now) -cne [System.Convert]::ToBase64String($before)) {
        Write-Host (Say 'thinkmoved' @($file)) -ForegroundColor Red
        return 1
    }
    if ($exists) {
        $backup = $file + '.backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff')
        [System.IO.File]::Copy($file, $backup)
        Write-Host (Say 'thinkcopy' @($backup))
    } else { [void](New-Item -ItemType Directory -Path $dir -Force) }
    [System.IO.File]::WriteAllText($file, $new, (New-Object System.Text.UTF8Encoding $false))
    Write-Host (Say 'thinkdone') -ForegroundColor Green
    return 0
}

# ------------------------------------------------------------------- main ---

if ($EnableThinking) { exit (Enable-Thinking) }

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
            Write-Host (Say 'oldnode' @($shown, ($MinNode -join '.'))) -ForegroundColor Yellow
            $nodePath = $null
        }
    }
}

# 2a. Node.js server. It runs in this window until it is closed or Ctrl+C is pressed.
#     The server itself picks a free port, notices an already running console,
#     prints the address and opens the browser.
if ($nodePath) {
    if (-not (Test-Path -LiteralPath $Entry -PathType Leaf)) {
        Write-Host (Say 'noentry' @($Entry)) -ForegroundColor Red
        exit 1
    }
    $serverArgs = @($Entry)
    if ($Port -gt 0) { $serverArgs += @('--port', [string]$Port) }
    if ($NoOpen) { $serverArgs += '--no-open' }
    if ($Lan) { $serverArgs += '--lan' }
    # (a folder path must not end with a backslash: it would swallow the closing quote)
    if ($ClaudeDir) { $serverArgs += @('--root', $ClaudeDir.TrimEnd('\', '/')) }
    if ($Lang -ne 'auto') { $serverArgs += @('--lang', $Lang) }
    & $nodePath @serverArgs
    exit $LASTEXITCODE
}

# 2b. Built-in mini server (runs inside this PowerShell until Ctrl+C).
if (-not (Test-Path -LiteralPath $MiniScript -PathType Leaf)) {
    Write-Host (Say 'noentry' @($MiniScript)) -ForegroundColor Red
    exit 1
}
if ($Lan) { Write-Host (Say 'lanmini') -ForegroundColor Yellow }
$miniArgs = @{ Lang = $Lang }
if ($Port -gt 0) { $miniArgs['Port'] = $Port }
if ($NoOpen) { $miniArgs['NoOpen'] = $true }
if ($ClaudeDir) { $miniArgs['ClaudeDir'] = @($ClaudeDir) }
$global:LASTEXITCODE = 0
& $MiniScript @miniArgs
exit $LASTEXITCODE
