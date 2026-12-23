<#
.SYNOPSIS
  Subagent Console - built-in mini server (pure PowerShell, no Node.js needed).

.DESCRIPTION
  Serves the static web UI and a tiny read-only JSON API over the Claude Code
  transcript folder (~/.claude/projects). The server only lists files and
  returns raw byte slices; ALL transcript parsing happens in the browser.

  Works in Windows PowerShell 5.1 and PowerShell 7+. Listens on the loopback
  address only (127.0.0.1), so no administrator rights and no firewall prompt.

  This file must stay pure ASCII (Windows PowerShell 5.1 reads a script without
  a byte order mark in the ANSI code page). Swedish letters are written as
  \uXXXX escapes and decoded by the U function.

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\subagent-console-mini.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\subagent-console-mini.ps1 -Port 4500 -NoOpen
#>
[CmdletBinding()]
param(
    # TCP port. 0 = use the default port and move up if it is busy.
    [int]$Port = 0,
    # Do not open the browser.
    [switch]$NoOpen,
    # Extra Claude config folders to read (the folder that contains "projects"), in
    # addition to the standard one: $env:CLAUDE_CONFIG_DIR if set, else ~/.claude
    [string[]]$ClaudeDir = @(),
    # Folder with the static web UI. Default: "web" next to this script.
    [string]$WebRoot = '',
    # tcp  = System.Net.Sockets.TcpListener on 127.0.0.1 (default, never needs admin)
    # http = System.Net.HttpListener on http://localhost:<port>/ (uses HTTP.sys on Windows)
    [ValidateSet('tcp', 'http')][string]$Listener = 'tcp',
    [ValidateSet('auto', 'sv', 'en')][string]$Lang = 'auto',
    # Do not look for Claude desktop app (Cowork) session folders.
    [switch]$NoDesktopScan
)

$ErrorActionPreference = 'Stop'

# A locked-down PowerShell (AppLocker / App Control / company policy) only allows a small
# set of .NET types. Nothing below can work then, so say so clearly and stop.
# (Only operations that are allowed in ConstrainedLanguage mode are used here.)
if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
    $mode = $ExecutionContext.SessionState.LanguageMode
    Write-Host ''
    Write-Host ([regex]::Unescape('PowerShell \u00e4r l\u00e5st p\u00e5 den h\u00e4r datorn (spr\u00e5kl\u00e4ge: {0}), s\u00e5 Subagent Console kan inte startas h\u00e4rifr\u00e5n.') -f $mode)
    Write-Host ([regex]::Unescape('Den inbyggda miniversionen beh\u00f6ver ett ol\u00e5st PowerShell. Har du Node.js? Starta d\u00e5:   node bin\\subagent-console.js'))
    Write-Host ''
    Write-Host ('PowerShell is locked down on this computer (language mode: {0}), so Subagent Console cannot be started from here.' -f $mode)
    Write-Host 'The built-in mini version needs an unlocked PowerShell. If you have Node.js, start:   node bin\subagent-console.js'
    Write-Host ''
    exit 1
}

$script:AppName = 'subagent-console'
$script:ServerKind = 'powershell-mini'
$script:Version = '0.1.0'
$script:DefaultPort = 4317          # must be the same as the Node.js server's default port
$envPort = 0
if ($env:SUBAGENT_CONSOLE_PORT -and [int]::TryParse($env:SUBAGENT_CONSOLE_PORT, [ref]$envPort) -and $envPort -gt 0) { $script:DefaultPort = $envPort }
$script:PortTries = 20
$script:MaxSlice = 8MB
$script:MaxTreeFiles = 20000
$script:MaxTreeDepth = 8
$script:ReadExtensions = @('.jsonl', '.json', '.txt')
$script:Epoch = New-Object System.DateTime 1970, 1, 1, 0, 0, 0, ([System.DateTimeKind]::Utc)
$script:Utf8 = New-Object System.Text.UTF8Encoding $false
$script:Roots = @()

# ---------------------------------------------------------------- helpers ---

function U([string]$Text) {
    # Decodes \uXXXX escapes so this file can stay pure ASCII.
    return [regex]::Unescape($Text)
}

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

$script:UiLang = Get-UiLang
$script:Text = @{
    running = @{
        sv = 'Subagent Console (inbyggd miniversion) \u00e4r ig\u00e5ng: {0}'
        en = 'Subagent Console (built-in mini version) is running: {0}'
    }
    stop    = @{
        sv = 'St\u00e4ng f\u00f6nstret eller tryck Ctrl+C f\u00f6r att st\u00e4nga av.'
        en = 'Close this window or press Ctrl+C to stop.'
    }
    reading = @{
        sv = 'L\u00e4ser fr\u00e5n: {0}'
        en = 'Reading from: {0}'
    }
    noroot  = @{
        sv = 'Hittar ingen Claude-mapp med konversationer ({0}). Har du k\u00f6rt Claude Code p\u00e5 den h\u00e4r datorn?'
        en = 'No Claude folder with conversations found ({0}). Have you run Claude Code on this computer?'
    }
    already = @{
        sv = 'Subagent Console \u00e4r redan ig\u00e5ng - \u00f6ppnar den i webbl\u00e4saren: {0}'
        en = 'Subagent Console is already running - opening it in your browser: {0}'
    }
    busy    = @{
        sv = 'Port {0} \u00e4r upptagen av ett annat program. Prova en annan, till exempel: -Port {1}'
        en = 'Port {0} is in use by another program. Try another one, for example: -Port {1}'
    }
    noweb   = @{
        sv = 'Hittar inte webbsidans filer ({0}). Bara API:t fungerar.'
        en = 'The web UI files were not found ({0}). Only the API works.'
    }
}

function Say([string]$Id, [object[]]$FormatArgs = @()) {
    $template = U $script:Text[$Id][$script:UiLang]
    if ($FormatArgs.Count -gt 0) { return ($template -f $FormatArgs) }
    return $template
}

function ConvertTo-JsonText([string]$Value) {
    # JSON string literal. Fast path for the usual case (nothing to escape).
    if ($null -eq $Value) { return 'null' }
    if ($Value -notmatch '["\\\x00-\x1f]') { return '"' + $Value + '"' }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('"')
    foreach ($ch in $Value.ToCharArray()) {
        $code = [int]$ch
        if ($ch -eq '"') { [void]$sb.Append('\"') }
        elseif ($ch -eq '\') { [void]$sb.Append('\\') }
        elseif ($code -lt 32) { [void]$sb.Append('\u' + $code.ToString('x4')) }
        else { [void]$sb.Append($ch) }
    }
    [void]$sb.Append('"')
    return $sb.ToString()
}

function Get-EpochMs([System.DateTime]$UtcTime) {
    return [long][System.Math]::Floor(($UtcTime - $script:Epoch).TotalMilliseconds)
}

function Get-QueryTable([string]$Query) {
    # Parses "a=1&b=x%20y" into a hashtable. Always UTF-8, same on 5.1 and 7.
    $table = @{}
    if ([string]::IsNullOrEmpty($Query)) { return $table }
    foreach ($pair in $Query.Split('&')) {
        if ($pair -eq '') { continue }
        $eq = $pair.IndexOf('=', [System.StringComparison]::Ordinal)
        if ($eq -lt 0) { $name = $pair; $value = '' }
        else { $name = $pair.Substring(0, $eq); $value = $pair.Substring($eq + 1) }
        try {
            $name = [System.Uri]::UnescapeDataString($name.Replace('+', ' '))
            $value = [System.Uri]::UnescapeDataString($value.Replace('+', ' '))
        } catch { continue }
        $table[$name] = $value
    }
    return $table
}

function Test-SafeSegment([string]$Segment) {
    if ($Segment -eq '' -or $Segment -eq '.' -or $Segment -eq '..') { return $false }
    if ($Segment.Length -gt 255) { return $false }
    # no path separators, drive or stream colons, wildcards or control characters
    if ($Segment -match '[\\/:*?"<>|\x00-\x1f]') { return $false }
    # Windows silently drops trailing dots and spaces
    if ($Segment.EndsWith(' ', [System.StringComparison]::Ordinal) -or $Segment.EndsWith('.', [System.StringComparison]::Ordinal)) { return $false }
    # legacy DOS device names are special in every folder on older Windows
    $base = $Segment.Split('.')[0]
    if ($base -match '^(?i:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9]|CONIN\$|CONOUT\$)$') { return $false }
    return $true
}

function Resolve-SafePath([string]$Base, [string]$Relative) {
    # Returns a full path below $Base, or $null when the relative path is not allowed.
    # The API uses forward slashes only.
    if ([string]::IsNullOrEmpty($Relative)) { return $null }
    if ($Relative.Length -gt 2048) { return $null }
    $full = $Base
    foreach ($segment in $Relative.Split('/')) {
        if (-not (Test-SafeSegment $segment)) { return $null }
        $full = [System.IO.Path]::Combine($full, $segment)
    }
    return $full
}

function New-Response([int]$Status, [string]$ContentType, [byte[]]$Body, [hashtable]$Headers = @{}) {
    if ($null -eq $Body) { $Body = New-Object byte[] 0 }
    return @{ Status = $Status; ContentType = $ContentType; Body = $Body; Headers = $Headers }
}

function New-JsonResponse([string]$Json, [int]$Status = 200) {
    return New-Response $Status 'application/json; charset=utf-8' $script:Utf8.GetBytes($Json) @{ 'Cache-Control' = 'no-store' }
}

function New-ErrorResponse([int]$Status, [string]$Message) {
    return New-JsonResponse ('{"error":' + (ConvertTo-JsonText $Message) + '}') $Status
}

# ------------------------------------------------------------------ roots ---

function Add-Root([string]$Path, [string]$Kind, [string]$Label) {
    if (-not $Path) { return }
    $projects = $Path
    $candidate = Join-Path $Path 'projects'
    if (Test-Path -LiteralPath $candidate -PathType Container) { $projects = $candidate }
    if (-not (Test-Path -LiteralPath $projects -PathType Container)) { return }
    $full = [System.IO.Path]::GetFullPath($projects).TrimEnd('\', '/')
    foreach ($r in $script:Roots) { if ($r.Path -eq $full) { return } }
    $script:Roots += @{ Id = $script:Roots.Count; Kind = $Kind; Label = $Label; Path = $full }
}

function Find-DesktopRoots {
    # Claude desktop app, "local agent mode" (Cowork) sessions. Each session has
    # its own working folder with a .claude/projects folder inside:
    #   <app data>/local-agent-mode-sessions/<id>/<id>/<workdir>/.claude/projects
    # Best effort and read-only. See the research report for the sources.
    $bases = @()
    $override = $env:SUBAGENT_CONSOLE_DESKTOP_BASES
    if ($override) {
        $bases += $override.Split([System.IO.Path]::PathSeparator)
    } elseif (Test-IsWindows) {
        if ($env:APPDATA) {
            $bases += (Join-Path $env:APPDATA 'Claude')
            $bases += (Join-Path $env:APPDATA 'Claude-3p')
        }
        if ($env:LOCALAPPDATA) {
            $bases += (Join-Path $env:LOCALAPPDATA 'Claude-3p')
            $packages = Join-Path $env:LOCALAPPDATA 'Packages'
            if (Test-Path -LiteralPath $packages -PathType Container) {
                foreach ($pkg in @(Get-ChildItem -LiteralPath $packages -Directory -Filter 'Claude_*' -ErrorAction SilentlyContinue)) {
                    $cache = Join-Path $pkg.FullName 'LocalCache'
                    $bases += (Join-Path (Join-Path $cache 'Roaming') 'Claude')
                    $bases += (Join-Path (Join-Path $cache 'Roaming') 'Claude-3p')
                    $bases += (Join-Path (Join-Path $cache 'Local') 'Claude-3p')
                }
            }
        }
    }
    foreach ($base in $bases) {
        if (-not $base) { continue }
        $sessions = Join-Path $base 'local-agent-mode-sessions'
        if (-not (Test-Path -LiteralPath $sessions -PathType Container)) { continue }
        try {
            foreach ($level1 in @([System.IO.Directory]::GetDirectories($sessions))) {
                foreach ($level2 in @([System.IO.Directory]::GetDirectories($level1))) {
                    foreach ($workdir in @([System.IO.Directory]::GetDirectories($level2))) {
                        $claude = Join-Path $workdir '.claude'
                        if (Test-Path -LiteralPath (Join-Path $claude 'projects') -PathType Container) {
                            Add-Root $claude 'cowork' ('Cowork ' + [System.IO.Path]::GetFileName($workdir))
                            if ($script:Roots.Count -ge 300) { return }
                        }
                    }
                }
            }
        } catch { }
    }
}

function Initialize-Roots {
    $script:Roots = @()
    # Where Claude Code itself keeps its files ...
    $dir = $env:CLAUDE_CONFIG_DIR
    if (-not $dir) { $dir = Join-Path $HOME '.claude' }
    Add-Root $dir 'code' 'Claude Code'
    # ... plus any extra folders given with -ClaudeDir
    foreach ($extra in @($ClaudeDir | Where-Object { $_ })) { Add-Root $extra 'code' ('Claude Code (' + $extra + ')') }
    if (-not $NoDesktopScan) { Find-DesktopRoots }
}

function Get-Root([hashtable]$Query) {
    $index = 0
    if ($Query.ContainsKey('root')) {
        if (-not [int]::TryParse($Query['root'], [ref]$index)) { return $null }
    }
    if ($index -lt 0 -or $index -ge $script:Roots.Count) { return $null }
    return $script:Roots[$index]
}

# --------------------------------------------------------------- handlers ---

function Get-HealthJson {
    return '{"app":"' + $script:AppName + '","server":"' + $script:ServerKind + '","version":"' + $script:Version +
    '","powershell":"' + $PSVersionTable.PSVersion.ToString() + '","listener":"' + $Listener +
    '","live":"poll","api":"raw","roots":' + $script:Roots.Count + '}'
}

function Get-RootsJson {
    $items = @()
    foreach ($r in $script:Roots) {
        $items += '{"id":' + $r.Id + ',"kind":"' + $r.Kind + '","label":' + (ConvertTo-JsonText $r.Label) +
        ',"path":' + (ConvertTo-JsonText $r.Path) + '}'
    }
    return '{"roots":[' + ($items -join ',') + ']}'
}

function Get-ProjectsJson([hashtable]$Root) {
    $items = @()
    $dirInfo = New-Object System.IO.DirectoryInfo $Root.Path
    foreach ($project in @($dirInfo.GetDirectories())) {
        $count = 0
        $latest = $project.LastWriteTimeUtc
        try {
            foreach ($file in @($project.GetFiles('*.jsonl'))) {
                $count++
                if ($file.LastWriteTimeUtc -gt $latest) { $latest = $file.LastWriteTimeUtc }
            }
        } catch { }
        $items += '{"name":' + (ConvertTo-JsonText $project.Name) + ',"sessions":' + $count +
        ',"latestMs":' + (Get-EpochMs $latest) + '}'
    }
    return '{"root":' + $Root.Id + ',"projects":[' + ($items -join ',') + ']}'
}

function Get-SessionsJson([hashtable]$Root, [string]$Project) {
    $projectDir = Resolve-SafePath $Root.Path $Project
    if (-not $projectDir -or -not (Test-Path -LiteralPath $projectDir -PathType Container)) { return $null }
    $sessions = @{}
    $dirInfo = New-Object System.IO.DirectoryInfo $projectDir
    foreach ($file in @($dirInfo.GetFiles('*.jsonl'))) {
        $id = [System.IO.Path]::GetFileNameWithoutExtension($file.Name)
        $sessions[$id] = @{ Size = $file.Length; Mtime = (Get-EpochMs $file.LastWriteTimeUtc); HasFile = $true; HasDir = $false; Agents = 0 }
    }
    foreach ($dir in @($dirInfo.GetDirectories())) {
        $sub = Join-Path $dir.FullName 'subagents'
        $hasSub = Test-Path -LiteralPath $sub -PathType Container
        if (-not $sessions.ContainsKey($dir.Name)) {
            if (-not $hasSub) { continue }
            $sessions[$dir.Name] = @{ Size = 0; Mtime = (Get-EpochMs $dir.LastWriteTimeUtc); HasFile = $false; HasDir = $true; Agents = 0 }
        }
        $entry = $sessions[$dir.Name]
        $entry.HasDir = $true
        if ($hasSub) {
            try {
                $entry.Agents = @([System.IO.Directory]::GetFiles($sub, 'agent-*.jsonl', [System.IO.SearchOption]::AllDirectories)).Count
            } catch { }
        }
    }
    $items = @()
    foreach ($id in $sessions.Keys) {
        $e = $sessions[$id]
        $items += '{"id":' + (ConvertTo-JsonText $id) + ',"size":' + $e.Size + ',"mtimeMs":' + $e.Mtime +
        ',"hasFile":' + $e.HasFile.ToString().ToLowerInvariant() + ',"hasDir":' + $e.HasDir.ToString().ToLowerInvariant() +
        ',"agents":' + $e.Agents + '}'
    }
    return '{"root":' + $Root.Id + ',"project":' + (ConvertTo-JsonText $Project) + ',"sessions":[' + ($items -join ',') + ']}'
}

function Get-TreeJson([hashtable]$Root, [string]$Project, [string]$Session) {
    # Lists every file of one session: the main transcript and everything in the
    # session folder (subagents/, subagents/workflows/wf_x/, tool-results/ ...).
    $projectDir = Resolve-SafePath $Root.Path $Project
    if (-not $projectDir -or -not (Test-SafeSegment $Session)) { return $null }
    if (-not (Test-Path -LiteralPath $projectDir -PathType Container)) { return $null }
    $prefix = $Project + '/'
    $files = New-Object System.Collections.ArrayList
    $truncated = $false

    $main = Join-Path $projectDir ($Session + '.jsonl')
    if (Test-Path -LiteralPath $main -PathType Leaf) {
        $info = New-Object System.IO.FileInfo $main
        [void]$files.Add('{"path":' + (ConvertTo-JsonText ($prefix + $Session + '.jsonl')) + ',"size":' + $info.Length +
            ',"mtimeMs":' + (Get-EpochMs $info.LastWriteTimeUtc) + ',"main":true}')
    }

    $sessionDir = Join-Path $projectDir $Session
    if (Test-Path -LiteralPath $sessionDir -PathType Container) {
        $stack = New-Object System.Collections.Stack
        $stack.Push(@{ Dir = $sessionDir; Rel = ($prefix + $Session); Depth = 0 })
        while ($stack.Count -gt 0 -and -not $truncated) {
            $item = $stack.Pop()
            $entries = @()
            try { $entries = @((New-Object System.IO.DirectoryInfo $item.Dir).GetFileSystemInfos()) } catch { continue }
            foreach ($entry in $entries) {
                $rel = $item.Rel + '/' + $entry.Name
                $isDir = (($entry.Attributes -band [System.IO.FileAttributes]::Directory) -ne 0)
                $isLink = (($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0)
                if ($isDir) {
                    if (-not $isLink -and $item.Depth -lt $script:MaxTreeDepth) {
                        $stack.Push(@{ Dir = $entry.FullName; Rel = $rel; Depth = ($item.Depth + 1) })
                    }
                    continue
                }
                if ($files.Count -ge $script:MaxTreeFiles) { $truncated = $true; break }
                [void]$files.Add('{"path":' + (ConvertTo-JsonText $rel) + ',"size":' + $entry.Length +
                    ',"mtimeMs":' + (Get-EpochMs $entry.LastWriteTimeUtc) + '}')
            }
        }
    }
    return '{"root":' + $Root.Id + ',"project":' + (ConvertTo-JsonText $Project) + ',"session":' + (ConvertTo-JsonText $Session) +
    ',"truncated":' + $truncated.ToString().ToLowerInvariant() + ',"files":[' + (@($files) -join ',') + ']}'
}

function Read-Slice([hashtable]$Root, [hashtable]$Query) {
    $rel = [string]$Query['path']
    $full = Resolve-SafePath $Root.Path $rel
    if (-not $full) { return New-ErrorResponse 400 'bad path' }
    $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
    if ($script:ReadExtensions -notcontains $ext) { return New-ErrorResponse 403 'file type not allowed' }
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return New-ErrorResponse 404 'not found' }

    [long]$offset = 0
    [long]$length = $script:MaxSlice
    if ($Query.ContainsKey('offset') -and -not [long]::TryParse($Query['offset'], [ref]$offset)) { return New-ErrorResponse 400 'bad offset' }
    if ($Query.ContainsKey('length') -and -not [long]::TryParse($Query['length'], [ref]$length)) { return New-ErrorResponse 400 'bad length' }
    if ($offset -lt 0 -or $length -lt 0) { return New-ErrorResponse 400 'bad range' }
    if ($length -gt $script:MaxSlice) { $length = $script:MaxSlice }

    # FileShare ReadWrite+Delete: Claude Code may be appending to this file right now.
    # The size comes from the open handle, so it is current even when the folder
    # listing is stale (NTFS updates directory entries lazily).
    $share = [System.IO.FileShare]'ReadWrite, Delete'
    $stream = New-Object System.IO.FileStream($full, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, $share)
    try {
        [long]$size = $stream.Length
        if ($offset -gt $size) { $offset = $size }
        [int]$count = [System.Math]::Min($length, $size - $offset)
        $buffer = New-Object byte[] $count
        if ($count -gt 0) {
            [void]$stream.Seek($offset, [System.IO.SeekOrigin]::Begin)
            $done = 0
            while ($done -lt $count) {
                $n = $stream.Read($buffer, $done, $count - $done)
                if ($n -le 0) { break }
                $done += $n
            }
            if ($done -lt $count) {
                $short = New-Object byte[] $done
                [System.Array]::Copy($buffer, $short, $done)
                $buffer = $short
            }
        }
    } finally {
        $stream.Dispose()
    }
    return New-Response 200 'application/octet-stream' $buffer @{
        'Cache-Control' = 'no-store'
        'X-File-Size'   = [string]$size
        'X-Offset'      = [string]$offset
    }
}

$script:ContentTypes = @{
    '.html' = 'text/html; charset=utf-8'
    '.js'   = 'text/javascript; charset=utf-8'
    '.mjs'  = 'text/javascript; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
    '.svg'  = 'image/svg+xml'
    '.png'  = 'image/png'
    '.ico'  = 'image/x-icon'
    '.txt'  = 'text/plain; charset=utf-8'
    '.woff2' = 'font/woff2'
    '.map'  = 'application/json; charset=utf-8'
}
$script:HtmlCsp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

function Get-StaticResponse([string]$UrlPath) {
    $rel = $UrlPath.TrimStart('/')
    if ($rel -eq '') { $rel = 'index.html' }
    if (-not $script:WebRootFull) {
        $html = '<!doctype html><meta charset="utf-8"><title>Subagent Console</title><p>Subagent Console mini server is running, but the web UI files were not found. The API is at <code>/api/health</code>.</p>'
        return New-Response 200 'text/html; charset=utf-8' $script:Utf8.GetBytes($html) @{ 'Content-Security-Policy' = $script:HtmlCsp }
    }
    $full = Resolve-SafePath $script:WebRootFull $rel
    if (-not $full -or -not (Test-Path -LiteralPath $full -PathType Leaf)) { return New-ErrorResponse 404 'not found' }
    $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
    $type = $script:ContentTypes[$ext]
    if (-not $type) { return New-ErrorResponse 404 'not found' }
    $bytes = [System.IO.File]::ReadAllBytes($full)
    $headers = @{ 'Cache-Control' = 'no-cache' }
    if ($ext -eq '.html') { $headers['Content-Security-Policy'] = $script:HtmlCsp }
    return New-Response 200 $type $bytes $headers
}

function Test-HostAllowed([string]$HostHeader, [int]$ListenPort) {
    # DNS rebinding protection: only answer when the browser asked for this machine.
    if ([string]::IsNullOrEmpty($HostHeader)) { return $false }
    $h = $HostHeader.Trim().ToLowerInvariant()
    foreach ($name in @('localhost', '127.0.0.1', '[::1]')) {
        if ($h -eq $name -or $h -eq ($name + ':' + $ListenPort)) { return $true }
    }
    return $false
}

function Invoke-Route([string]$Method, [string]$RawTarget, [hashtable]$Headers, [bool]$RemoteIsLoopback, [int]$ListenPort) {
    # $Headers keys are lower-case. Returns a response hashtable.
    try {
        if (-not $RemoteIsLoopback) { return New-ErrorResponse 403 'local connections only' }
        if (-not (Test-HostAllowed ([string]$Headers['host']) $ListenPort)) { return New-ErrorResponse 403 'bad host header' }
        if ($Method -ne 'GET' -and $Method -ne 'HEAD') {
            $resp = New-ErrorResponse 405 'method not allowed'
            $resp.Headers['Allow'] = 'GET, HEAD'
            return $resp
        }
        $pathPart = $RawTarget
        $queryPart = ''
        $q = $RawTarget.IndexOf('?', [System.StringComparison]::Ordinal)
        if ($q -ge 0) { $pathPart = $RawTarget.Substring(0, $q); $queryPart = $RawTarget.Substring($q + 1) }
        if ($pathPart.Length -gt 2048 -or -not $pathPart.StartsWith('/', [System.StringComparison]::Ordinal)) { return New-ErrorResponse 400 'bad request' }
        try { $path = [System.Uri]::UnescapeDataString($pathPart) } catch { return New-ErrorResponse 400 'bad request' }

        if (-not $path.StartsWith('/api/', [System.StringComparison]::Ordinal)) { return Get-StaticResponse $path }

        # A page from another site must not be able to query the API. Browsers send
        # Sec-Fetch-Site; "none" = typed address or bookmark, "same-origin" = our own page.
        $site = [string]$Headers['sec-fetch-site']
        if ($site -and $site -ne 'same-origin' -and $site -ne 'none') { return New-ErrorResponse 403 'cross-site request refused' }
        $origin = [string]$Headers['origin']
        if ($origin -and $origin.ToLowerInvariant() -ne ('http://' + ([string]$Headers['host']).Trim().ToLowerInvariant())) { return New-ErrorResponse 403 'cross-origin request refused' }

        $query = Get-QueryTable $queryPart
        if ($path -eq '/api/health') { return New-JsonResponse (Get-HealthJson) }
        if ($path -eq '/api/raw/roots') { return New-JsonResponse (Get-RootsJson) }

        $root = Get-Root $query
        if (-not $root) { return New-ErrorResponse 404 'unknown root' }
        $json = $null
        if ($path -eq '/api/raw/projects') { $json = Get-ProjectsJson $root }
        elseif ($path -eq '/api/raw/sessions') { $json = Get-SessionsJson $root ([string]$query['project']) }
        elseif ($path -eq '/api/raw/tree') { $json = Get-TreeJson $root ([string]$query['project']) ([string]$query['session']) }
        elseif ($path -eq '/api/raw/read') { return Read-Slice $root $query }
        else { return New-ErrorResponse 404 'unknown endpoint' }
        if ($null -eq $json) { return New-ErrorResponse 404 'not found' }
        return New-JsonResponse $json
    } catch {
        return New-ErrorResponse 500 ('server error: ' + $_.Exception.Message)
    }
}

$script:Reasons = @{ 200 = 'OK'; 400 = 'Bad Request'; 403 = 'Forbidden'; 404 = 'Not Found'; 405 = 'Method Not Allowed'; 408 = 'Request Timeout'; 431 = 'Request Header Fields Too Large'; 500 = 'Internal Server Error' }

function Get-CommonHeaders {
    return @{
        'X-Content-Type-Options'       = 'nosniff'
        'Cross-Origin-Resource-Policy' = 'same-origin'
        'Referrer-Policy'              = 'no-referrer'
    }
}

# ------------------------------------------------------------ tcp listener ---

function Send-TcpResponse($Client, [hashtable]$Response, [bool]$HeadOnly) {
    $reason = $script:Reasons[$Response.Status]
    if (-not $reason) { $reason = 'Status' }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('HTTP/1.1 ' + $Response.Status + ' ' + $reason + "`r`n")
    [void]$sb.Append('Content-Type: ' + $Response.ContentType + "`r`n")
    [void]$sb.Append('Content-Length: ' + $Response.Body.Length + "`r`n")
    [void]$sb.Append("Connection: close`r`n")
    $all = Get-CommonHeaders
    foreach ($key in $Response.Headers.Keys) { $all[$key] = $Response.Headers[$key] }
    foreach ($key in $all.Keys) { [void]$sb.Append($key + ': ' + $all[$key] + "`r`n") }
    [void]$sb.Append("`r`n")
    $head = [System.Text.Encoding]::ASCII.GetBytes($sb.ToString())
    try {
        $stream = $Client.GetStream()
        $stream.WriteTimeout = 15000
        $stream.Write($head, 0, $head.Length)
        if (-not $HeadOnly -and $Response.Body.Length -gt 0) { $stream.Write($Response.Body, 0, $Response.Body.Length) }
        $stream.Flush()
        try { $Client.Client.Shutdown([System.Net.Sockets.SocketShutdown]::Send) } catch { }
    } catch { }
    try { $Client.Close() } catch { }
}

function Start-TcpServer([int]$ListenPort) {
    $tcp = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Loopback, $ListenPort)
    $tcp.Start(64)
    return $tcp
}

function Invoke-TcpLoop($Server, [int]$ListenPort) {
    $pending = New-Object System.Collections.ArrayList
    $buffer = New-Object byte[] 16384
    while ($true) {
        $busy = $false
        while ($Server.Pending()) {
            $client = $Server.AcceptTcpClient()
            $client.NoDelay = $true
            [void]$pending.Add(@{ Client = $client; Data = (New-Object System.IO.MemoryStream); Since = [System.DateTime]::UtcNow })
            $busy = $true
        }
        for ($i = $pending.Count - 1; $i -ge 0; $i--) {
            $state = $pending[$i]
            $socket = $state.Client.Client
            $remove = $false
            try {
                if ($socket.Available -gt 0) {
                    $busy = $true
                    $n = $socket.Receive($buffer, 0, $buffer.Length, [System.Net.Sockets.SocketFlags]::None)
                    if ($n -gt 0) { $state.Data.Write($buffer, 0, $n) }
                    $text = [System.Text.Encoding]::ASCII.GetString($state.Data.ToArray())
                    $end = $text.IndexOf("`r`n`r`n", [System.StringComparison]::Ordinal)
                    if ($end -ge 0) {
                        $remove = $true
                        $lines = $text.Substring(0, $end).Split(@("`r`n"), [System.StringSplitOptions]::None)
                        $parts = $lines[0].Split(' ')
                        if ($parts.Count -ne 3 -or -not $parts[2].StartsWith('HTTP/1.', [System.StringComparison]::Ordinal)) {
                            Send-TcpResponse $state.Client (New-ErrorResponse 400 'bad request') $false
                        } else {
                            $headers = @{}
                            for ($k = 1; $k -lt $lines.Count; $k++) {
                                $colon = $lines[$k].IndexOf(':', [System.StringComparison]::Ordinal)
                                if ($colon -gt 0) { $headers[$lines[$k].Substring(0, $colon).Trim().ToLowerInvariant()] = $lines[$k].Substring($colon + 1).Trim() }
                            }
                            $isLocal = [System.Net.IPAddress]::IsLoopback($socket.RemoteEndPoint.Address)
                            $response = Invoke-Route $parts[0] $parts[1] $headers $isLocal $ListenPort
                            Send-TcpResponse $state.Client $response ($parts[0] -eq 'HEAD')
                        }
                    } elseif ($state.Data.Length -gt 32768) {
                        $remove = $true
                        Send-TcpResponse $state.Client (New-ErrorResponse 431 'request too large') $false
                    }
                } elseif ($socket.Poll(0, [System.Net.Sockets.SelectMode]::SelectRead)) {
                    # readable with nothing available = the other side closed the connection
                    $remove = $true
                    try { $state.Client.Close() } catch { }
                } elseif (([System.DateTime]::UtcNow - $state.Since).TotalSeconds -gt 10) {
                    # idle connection (browsers open spare connections) - let it go
                    $remove = $true
                    try { $state.Client.Close() } catch { }
                }
            } catch {
                $remove = $true
                try { $state.Client.Close() } catch { }
            }
            if ($remove) { $pending.RemoveAt($i) }
        }
        if (-not $busy) {
            if ($pending.Count -eq 0) {
                # sleep until a connection arrives (max 250 ms, so Ctrl+C stays responsive)
                [void]$Server.Server.Poll(250000, [System.Net.Sockets.SelectMode]::SelectRead)
            } else {
                Start-Sleep -Milliseconds 10
            }
        }
    }
}

# ----------------------------------------------------------- http listener ---

function Start-HttpServer([int]$ListenPort) {
    $http = New-Object System.Net.HttpListener
    $http.Prefixes.Add('http://localhost:' + $ListenPort + '/')
    $http.Start()
    return $http
}

function Invoke-HttpLoop($Server, [int]$ListenPort) {
    while ($Server.IsListening) {
        $task = $Server.GetContextAsync()
        while (-not $task.Wait(250)) { }
        $context = $null
        try { $context = $task.Result } catch { continue }
        try {
            # One bad request must never stop the server, so everything is inside try.
            $request = $context.Request
            $headers = @{}
            foreach ($key in $request.Headers.AllKeys) { $headers[$key.ToLowerInvariant()] = $request.Headers[$key] }
            $remote = $request.RemoteEndPoint
            $isLocal = ($null -ne $remote) -and [System.Net.IPAddress]::IsLoopback($remote.Address)
            $response = Invoke-Route $request.HttpMethod $request.RawUrl $headers $isLocal $ListenPort
            $out = $context.Response
            $out.StatusCode = $response.Status
            $out.ContentType = $response.ContentType
            $all = Get-CommonHeaders
            foreach ($key in $response.Headers.Keys) { $all[$key] = $response.Headers[$key] }
            foreach ($key in $all.Keys) { $out.Headers[$key] = $all[$key] }
            $out.ContentLength64 = $response.Body.Length
            if ($request.HttpMethod -ne 'HEAD' -and $response.Body.Length -gt 0) {
                $out.OutputStream.Write($response.Body, 0, $response.Body.Length)
            }
            $out.Close()
        } catch {
            try { $context.Response.Abort() } catch { }
        }
    }
}

function Test-OurServer([int]$TestPort) {
    # Is the program on this port a Subagent Console (Node.js or mini)? Asks /api/health
    # over a plain socket, so no proxy settings are involved.
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync('127.0.0.1', $TestPort)
        if (-not ($task.Wait(600) -and $client.Connected)) { return $false }
        $stream = $client.GetStream()
        $stream.ReadTimeout = 1500
        $stream.WriteTimeout = 1500
        $bytes = [System.Text.Encoding]::ASCII.GetBytes("GET /api/health HTTP/1.1`r`nHost: 127.0.0.1:$TestPort`r`nConnection: close`r`n`r`n")
        $stream.Write($bytes, 0, $bytes.Length)
        $buffer = New-Object byte[] 4096
        $text = ''
        while ($text.Length -lt 16384) {
            $n = $stream.Read($buffer, 0, $buffer.Length)
            if ($n -le 0) { break }
            $text += [System.Text.Encoding]::ASCII.GetString($buffer, 0, $n)
        }
        return ($text -match ('"app"\s*:\s*"' + $script:AppName + '"'))
    } catch {
        return $false
    } finally {
        try { $client.Close() } catch { }
    }
}

# ------------------------------------------------------------------- main ---

Initialize-Roots

$script:WebRootFull = $null
$web = $WebRoot
if (-not $web) { $web = Join-Path $PSScriptRoot 'web' }
if (Test-Path -LiteralPath $web -PathType Container) {
    $script:WebRootFull = [System.IO.Path]::GetFullPath($web).TrimEnd('\', '/')
} else {
    Write-Host (Say 'noweb' @($web)) -ForegroundColor Yellow
}

$explicitPort = ($Port -gt 0)
$candidate = $script:DefaultPort
if ($explicitPort) { $candidate = $Port }
$server = $null
$tries = 0
while (-not $server) {
    try {
        if ($Listener -eq 'http') { $server = Start-HttpServer $candidate }
        else { $server = Start-TcpServer $candidate }
    } catch {
        # Busy port, or a port Windows has reserved (Hyper-V / WSL exclusion ranges
        # give "access denied" instead of "in use").
        # Is it Subagent Console itself (started twice)? Then just show it.
        if (Test-OurServer $candidate) {
            $running = 'http://localhost:' + $candidate + '/'
            Write-Host (Say 'already' @($running)) -ForegroundColor Green
            if (-not $NoOpen) { try { Start-Process $running } catch { } }
            exit 0
        }
        # Something else: try the next port.
        $tries++
        if ($explicitPort -or $tries -ge $script:PortTries) {
            Write-Host (Say 'busy' @($candidate, ($candidate + 1))) -ForegroundColor Red
            Write-Host ('  ' + $_.Exception.Message) -ForegroundColor DarkGray
            exit 1
        }
        $candidate++
    }
}

$url = 'http://localhost:' + $candidate + '/'
Write-Host ''
Write-Host (Say 'running' @($url)) -ForegroundColor Green
if ($script:Roots.Count -eq 0) {
    $shown = $env:CLAUDE_CONFIG_DIR
    if (-not $shown) { $shown = Join-Path $HOME '.claude' }
    Write-Host (Say 'noroot' @($shown)) -ForegroundColor Yellow
} else {
    foreach ($r in $script:Roots | Select-Object -First 3) { Write-Host (Say 'reading' @($r.Path)) }
    if ($script:Roots.Count -gt 3) { Write-Host ('  ... +' + ($script:Roots.Count - 3)) }
}
Write-Host (Say 'stop')
Write-Host ''

if (-not $NoOpen) {
    try { Start-Process $url } catch { }
}

try {
    if ($Listener -eq 'http') { Invoke-HttpLoop $server $candidate }
    else { Invoke-TcpLoop $server $candidate }
} finally {
    try { $server.Stop() } catch { }
    if ($Listener -eq 'http') { try { $server.Close() } catch { } }
}
