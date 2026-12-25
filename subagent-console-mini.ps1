<#
.SYNOPSIS
  Subagent Console for Claude - built-in mini server (pure PowerShell, no Node.js needed).

.DESCRIPTION
  Serves the web page (app/web, app/core) and a small read-only API over the Claude Code
  transcript folder (~/.claude/projects). The server only lists files and returns raw
  bytes; ALL transcript parsing happens in the browser.

  Works in Windows PowerShell 5.1 and PowerShell 7+. Listens on 127.0.0.1 only, so no
  administrator rights and no firewall question.

  Requests (GET and HEAD only, everything else is refused):
    /                  app/web/index.html;  /x = app/web/x;  /core/x = app/core/x
    /api/health        {"app":"subagent-console","mode":"mini","roots":[{"id":0,"label":".."}],..}
    /api/raw/roots     {"roots":[{"id","kind","label","path"}]}
    /api/raw/projects?root=0               {"projects":[{"name","sessions","latestMs"}]}
    /api/raw/sessions?root=0&project=P     {"sessions":[{"id","size","mtimeMs","hasFile","hasDir","agents"}]}
    /api/raw/tree?root=0[&project=P[&session=S]]
                       {"truncated":false,"files":[{"path","size","mtimeMs"}]} - of the whole root,
                       one project or one session; "path" is relative to the root, with "/"
    /api/raw/read?root=0&path=REL&offset=0&length=N
                       raw bytes (at most 8 MiB); X-File-Size = size right now, X-Offset = start used

  This file must stay pure ASCII (Windows PowerShell 5.1 reads a script without
  a byte order mark in the ANSI code page).

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\subagent-console-mini.ps1

.EXAMPLE
  powershell -NoProfile -ExecutionPolicy Bypass -File .\subagent-console-mini.ps1 -Port 4500 -NoOpen
#>
[CmdletBinding()]
param(
    # TCP port. 0 = the default port; if it is busy the next free one is used.
    [int]$Port = 0,
    # Do not open it, only show the address.
    [switch]$NoOpen,
    # Open an ordinary browser tab instead of a window of its own.
    [switch]$Tab,
    # Extra Claude config folders to read (the folder that contains "projects"), in
    # addition to $env:CLAUDE_CONFIG_DIR and ~/.claude
    [string[]]$ClaudeDir = @(),
    # Folder with web/ and core/. Default: "app" next to this script.
    [string]$AppDir = '',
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
    Write-Host ('PowerShell is locked down on this computer (language mode: {0}), so Subagent Console for Claude cannot be started from here.' -f $mode)
    Write-Host 'The built-in mini version needs an unlocked PowerShell. If you have Node.js, start:   node app\cli.mjs'
    Write-Host ''
    exit 1
}

$script:AppName = 'subagent-console'
$script:Version = '0.0.0'            # read from app/.claude-plugin/plugin.json below
$script:DefaultPort = 4477          # the same as the Node.js server's default port
$envPort = 0
if ($env:SUBAGENT_CONSOLE_PORT -and [int]::TryParse($env:SUBAGENT_CONSOLE_PORT, [ref]$envPort) -and $envPort -gt 0) { $script:DefaultPort = $envPort }
$script:PortTries = 20
$script:MaxSlice = 8MB
$script:MaxTreeFiles = 50000
$script:MaxTreeDepth = 8
$script:ReadExtensions = @('.jsonl', '.json', '.txt')
$script:ListExtensions = @('.jsonl', '.json', '.txt', '.js')
$script:WorkflowScript = '^[^/]+/[^/]+/workflows/scripts/[^/]+\.js$'      # the page reads the planned phases in it
$script:EpochTicks = (New-Object System.DateTime 1970, 1, 1, 0, 0, 0, ([System.DateTimeKind]::Utc)).Ticks
$script:Utf8 = New-Object System.Text.UTF8Encoding $false
$script:Roots = @()

# ---------------------------------------------------------------- helpers ---

function Test-IsWindows {
    return ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
}

function Get-HomeDir {
    # Claude Code uses %USERPROFILE%. $HOME can be another (network) drive on company computers.
    if ((Test-IsWindows) -and $env:USERPROFILE) { return $env:USERPROFILE }
    return $HOME
}

function Get-UserKey {
    # Whose console is it? The same as userKey() in app/server/roots.mjs.
    # (This class works also where Windows only allows FIPS-approved cryptography.)
    $sha = New-Object System.Security.Cryptography.SHA256CryptoServiceProvider
    $hash = $sha.ComputeHash($script:Utf8.GetBytes((Get-HomeDir) + "`n" + $env:CLAUDE_CONFIG_DIR))
    return [System.BitConverter]::ToString($hash).Replace('-', '').Substring(0, 12).ToLowerInvariant()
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
    return [long][System.Math]::Floor(($UtcTime.Ticks - $script:EpochTicks) / 10000)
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

function Test-IsLink($Entry) {
    # Symbolic links and junctions are never followed: they could lead out of the known folder.
    # (Files kept in OneDrive are reparse points too, but not links: they have no LinkType.)
    if (($Entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -eq 0) { return $false }
    return [bool]$Entry.LinkType
}

function Test-LinkBelow([string]$Base, [string]$Relative) {
    # $true when any step from $Base to $Base/$Relative is a link.
    $path = $Base
    foreach ($segment in $Relative.Split('/')) {
        $path = [System.IO.Path]::Combine($path, $segment)
        if (Test-IsLink (New-Object System.IO.FileInfo $path)) { return $true }
    }
    return $false
}

function New-Response([int]$Status, [string]$ContentType, [byte[]]$Body, [hashtable]$Headers = @{}) {
    if ($null -eq $Body) { $Body = New-Object byte[] 0 }
    return @{ Status = $Status; ContentType = $ContentType; Body = $Body; Headers = $Headers }
}

function New-JsonResponse([string]$Json, [int]$Status = 200) {
    return New-Response $Status 'application/json; charset=utf-8' $script:Utf8.GetBytes($Json) @{}
}

function New-ErrorResponse([int]$Status, [string]$Message) {
    return New-JsonResponse ('{"error":' + (ConvertTo-JsonText $Message) + '}') $Status
}

# ------------------------------------------------------------------ roots ---

function Add-Root([string]$Path, [string]$Kind, [string]$Label = '') {
    if (-not $Path) { return }
    $projects = $Path
    $candidate = Join-Path $Path 'projects'
    if (Test-Path -LiteralPath $candidate -PathType Container) { $projects = $candidate }
    if (-not (Test-Path -LiteralPath $projects -PathType Container)) { return }
    $full = [System.IO.Path]::GetFullPath($projects).TrimEnd('\', '/')
    foreach ($r in $script:Roots) { if ($r.Path -eq $full) { return } }
    if (-not $Label) {
        $Label = $full
        $userHome = (Get-HomeDir).TrimEnd('\', '/')
        if ($full.StartsWith($userHome, [System.StringComparison]::OrdinalIgnoreCase)) { $Label = '~' + $full.Substring($userHome.Length) }
    }
    $script:Roots += @{ Id = $script:Roots.Count; Kind = $Kind; Label = $Label; Path = $full }
}

function Find-DesktopRoots {
    # Claude desktop app, "local agent mode" (Cowork) sessions. Each session has
    # its own working folder with a .claude/projects folder inside:
    #   <app data>/local-agent-mode-sessions/<id>/<id>/<workdir>/.claude/projects
    # Best effort and read-only.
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
    if ($env:CLAUDE_CONFIG_DIR) { Add-Root $env:CLAUDE_CONFIG_DIR 'code' }
    Add-Root (Join-Path (Get-HomeDir) '.claude') 'code'
    foreach ($extra in @($ClaudeDir | Where-Object { $_ })) { Add-Root ($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($extra)) 'code' }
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
    $items = @()
    foreach ($r in $script:Roots) { $items += '{"id":' + $r.Id + ',"kind":"' + $r.Kind + '","label":' + (ConvertTo-JsonText $r.Label) + '}' }
    return '{"app":"' + $script:AppName + '","mode":"mini","version":' + (ConvertTo-JsonText $script:Version) + ',"apiVersion":1,"user":"' + (Get-UserKey) + '"' +
    ',"readOnly":true,"api":"raw","powershell":"' + $PSVersionTable.PSVersion.ToString() + '","roots":[' + ($items -join ',') + ']}'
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
        if (Test-IsLink $project) { continue }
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
    if (-not $projectDir -or -not (Test-Path -LiteralPath $projectDir -PathType Container) -or (Test-LinkBelow $Root.Path $Project)) { return $null }
    $sessions = @{}
    $dirInfo = New-Object System.IO.DirectoryInfo $projectDir
    foreach ($file in @($dirInfo.GetFiles('*.jsonl'))) {
        $id = [System.IO.Path]::GetFileNameWithoutExtension($file.Name)
        $sessions[$id] = @{ Size = $file.Length; Mtime = (Get-EpochMs $file.LastWriteTimeUtc); HasFile = $true; HasDir = $false; Agents = 0 }
    }
    foreach ($dir in @($dirInfo.GetDirectories())) {
        if (Test-IsLink $dir) { continue }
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
    # Lists the files of one session (the main transcript and everything in the session
    # folder: subagents/, subagents/workflows/wf_x/, tool-results/ ...), of one project
    # when $Session is empty, or of the whole root when $Project is empty too.
    if ($Session -and -not $Project) { return $null }
    $files = New-Object System.Collections.ArrayList
    $stack = New-Object System.Collections.Stack
    $truncated = $false
    $recent = [System.DateTime]::UtcNow.AddDays(-1)

    $start = $Root.Path
    $prefix = ''
    if ($Project) {
        $start = Resolve-SafePath $Root.Path $Project
        if (-not $start -or $Project.Contains('/')) { return $null }
        $prefix = $Project + '/'
    }
    if (-not (Test-Path -LiteralPath $start -PathType Container)) { return $null }
    if ($Project -and (Test-LinkBelow $Root.Path $Project)) { return $null }
    if ($Session) {
        if (-not (Test-SafeSegment $Session)) { return $null }
        $main = New-Object System.IO.FileInfo ([System.IO.Path]::Combine($start, $Session + '.jsonl'))
        if ($main.Exists -and -not (Test-IsLink $main)) {
            [void]$files.Add('{"path":' + (ConvertTo-JsonText ($prefix + $main.Name)) + ',"size":' + $main.Length +
                ',"mtimeMs":' + (Get-EpochMs $main.LastWriteTimeUtc) + ',"main":true}')
        }
        $start = [System.IO.Path]::Combine($start, $Session)
        $prefix += $Session + '/'
    }
    $startInfo = New-Object System.IO.DirectoryInfo $start
    if ($startInfo.Exists -and (-not $Session -or -not (Test-IsLink $startInfo))) { $stack.Push(@{ Dir = $startInfo; Rel = $prefix; Depth = 0 }) }

    while ($stack.Count -gt 0 -and -not $truncated) {
        $item = $stack.Pop()
        $entries = @()
        try { $entries = @($item.Dir.GetFileSystemInfos()) } catch { continue }
        foreach ($entry in $entries) {
            $name = $entry.Name
            if (($entry.Attributes -band [System.IO.FileAttributes]::Directory) -ne 0) {
                if ($item.Depth -lt $script:MaxTreeDepth -and -not (Test-IsLink $entry)) {
                    $stack.Push(@{ Dir = $entry; Rel = ($item.Rel + $name + '/'); Depth = ($item.Depth + 1) })
                }
                continue
            }
            $ext = $entry.Extension
            # agent-<id>.prefix.json is Claude Code's own cache diagnostics, one per agent
            if ($script:ListExtensions -notcontains $ext -or $name.EndsWith('.prefix.json', [System.StringComparison]::Ordinal)) { continue }
            if (Test-IsLink $entry) { continue }
            if ($files.Count -ge $script:MaxTreeFiles) { $truncated = $true; break }
            try {
                # NTFS updates folder listings lazily while a file is open for writing: ask the
                # file itself when it may be in use.
                if ($ext -eq '.jsonl' -and $entry.LastWriteTimeUtc -gt $recent) { $entry.Refresh() }
                [void]$files.Add('{"path":' + (ConvertTo-JsonText ($item.Rel + $name)) + ',"size":' + $entry.Length +
                    ',"mtimeMs":' + (Get-EpochMs $entry.LastWriteTimeUtc) + '}')
            } catch { }     # deleted while we were looking
        }
    }
    $json = '{"root":' + $Root.Id
    if ($Project) { $json += ',"project":' + (ConvertTo-JsonText $Project) }
    if ($Session) { $json += ',"session":' + (ConvertTo-JsonText $Session) }
    return $json + ',"truncated":' + $truncated.ToString().ToLowerInvariant() + ',"files":[' + (@($files) -join ',') + ']}'
}

function Read-Slice([hashtable]$Root, [hashtable]$Query) {
    $rel = [string]$Query['path']
    $full = Resolve-SafePath $Root.Path $rel
    if (-not $full) { return New-ErrorResponse 400 'bad path' }
    $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
    if ($script:ReadExtensions -notcontains $ext -and $rel -notmatch $script:WorkflowScript) { return New-ErrorResponse 403 'file type not allowed' }
    if (-not (Test-Path -LiteralPath $full -PathType Leaf) -or (Test-LinkBelow $Root.Path $rel)) { return New-ErrorResponse 404 'not found' }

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
        'X-File-Size' = [string]$size
        'X-Offset'    = [string]$offset
    }
}

$script:ContentTypes = @{
    '.html'  = 'text/html; charset=utf-8'
    '.mjs'   = 'text/javascript; charset=utf-8'
    '.js'    = 'text/javascript; charset=utf-8'
    '.css'   = 'text/css; charset=utf-8'
    '.json'  = 'application/json; charset=utf-8'
    '.svg'   = 'image/svg+xml'
    '.png'   = 'image/png'
    '.ico'   = 'image/x-icon'
    '.woff2' = 'font/woff2'
}

function Get-StaticResponse([string]$UrlPath) {
    # /core/x comes from app/core, everything else from app/web - as in the Node.js server.
    $rel = $UrlPath.Substring(1)
    if ($rel -eq '') { $rel = 'index.html' }
    $base = $script:WebDir
    if ($rel.StartsWith('core/', [System.StringComparison]::Ordinal)) { $base = $script:CoreDir; $rel = $rel.Substring(5) }
    $full = Resolve-SafePath $base $rel
    if (-not $full -or -not (Test-Path -LiteralPath $full -PathType Leaf)) { return New-ErrorResponse 404 'not found' }
    $type = $script:ContentTypes[[System.IO.Path]::GetExtension($full).ToLowerInvariant()]
    if (-not $type) { return New-ErrorResponse 404 'not found' }
    return New-Response 200 $type ([System.IO.File]::ReadAllBytes($full))
}

function Test-HostAllowed([string]$HostHeader, [int]$ListenPort) {
    # DNS rebinding protection: only answer when the browser asked for this machine.
    if ([string]::IsNullOrEmpty($HostHeader)) { return $false }
    $h = $HostHeader.Trim().ToLowerInvariant()
    foreach ($name in @('127.0.0.1', 'localhost', '[::1]')) {
        if ($h -eq ($name + ':' + $ListenPort)) { return $true }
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

        # A page from another site must not be able to ask for anything. Browsers send
        # Sec-Fetch-Site: "none" = typed address or bookmark, "same-origin" = our own page.
        # Only following a link to the start page is allowed from elsewhere.
        $site = [string]$Headers['sec-fetch-site']
        $isLink = ($path -eq '/' -and [string]$Headers['sec-fetch-mode'] -eq 'navigate' -and [string]$Headers['sec-fetch-dest'] -eq 'document')
        if ($site -and $site -ne 'same-origin' -and $site -ne 'none' -and -not $isLink) { return New-ErrorResponse 403 'cross-site request refused' }
        $origin = [string]$Headers['origin']
        if ($origin -and $origin.ToLowerInvariant() -ne ('http://' + ([string]$Headers['host']).Trim().ToLowerInvariant())) { return New-ErrorResponse 403 'cross-origin request refused' }

        if (-not $path.StartsWith('/api/', [System.StringComparison]::Ordinal)) { return Get-StaticResponse $path }

        $query = Get-QueryTable $queryPart
        if ($path -eq '/api/health') { return New-JsonResponse (Get-HealthJson) }
        if ($path -eq '/api/raw/roots') {
            if ($script:Roots.Count -eq 0) { Initialize-Roots }     # Claude Code was started for the first time after us
            return New-JsonResponse (Get-RootsJson)
        }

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

# The same policy as the Node.js server (app/server/http.mjs): no inline script or style, nothing
# remote, no framing, and Trusted Types turns innerHTML = "<text>" into an error.
$script:CommonHeaders = @{
    'Content-Security-Policy'      = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'; trusted-types 'none'"
    'X-Content-Type-Options'       = 'nosniff'
    'X-Frame-Options'              = 'DENY'
    'Referrer-Policy'              = 'no-referrer'
    'Cross-Origin-Resource-Policy' = 'same-origin'
    'Cross-Origin-Opener-Policy'   = 'same-origin'
    'Permissions-Policy'           = 'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
    'Cache-Control'                = 'no-store'
}

# ---------------------------------------------------------------- network ---

function Send-TcpResponse($Client, [hashtable]$Response, [bool]$HeadOnly) {
    $reason = $script:Reasons[$Response.Status]
    if (-not $reason) { $reason = 'Status' }
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('HTTP/1.1 ' + $Response.Status + ' ' + $reason + "`r`n")
    [void]$sb.Append('Content-Type: ' + $Response.ContentType + "`r`n")
    [void]$sb.Append('Content-Length: ' + $Response.Body.Length + "`r`n")
    [void]$sb.Append("Connection: close`r`n")
    foreach ($table in @($script:CommonHeaders, $Response.Headers)) {
        foreach ($key in $table.Keys) { [void]$sb.Append($key + ': ' + $table[$key] + "`r`n") }
    }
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

function Invoke-TcpLoop($Server, [int]$ListenPort, $Window = $null) {
    # Like any program: close the window and the console is gone. An open page asks for news all the time,
    # at least once a minute when it is minimized, so a longer silence means that nobody is looking.
    $born = [System.DateTime]::UtcNow
    $lastRequest = $born
    $closed = $null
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
                        $lastRequest = [System.DateTime]::UtcNow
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
                } elseif ($socket.Poll(0, [System.Net.Sockets.SelectMode]::SelectRead) -and $socket.Available -eq 0) {
                    # readable with nothing available = the other side closed the connection.
                    # Available is asked again AFTER Poll: a request may arrive between the two.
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
        if ($Window -and -not $closed -and $Window.HasExited) { $closed = [System.DateTime]::UtcNow }
        if ($closed) {
            # ended at once = handed to a browser that already runs, and the page may be open there
            $patience = 90
            if (($closed - $born).TotalSeconds -gt 5) { $patience = 5 }
            $since = $closed
            if ($lastRequest -gt $since) { $since = $lastRequest }
            if (([System.DateTime]::UtcNow - $since).TotalSeconds -gt $patience) { return }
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

# ----------------------------------------------------- a window of its own ---
# The same as app/server/open-browser.mjs: Edge or Chrome shows the page in a plain window, without
# address bar and tabs, with a small browser profile of its own that remembers size and place.

function Find-AppBrowser {
    if ($env:SUBAGENT_CONSOLE_BROWSER) { return $env:SUBAGENT_CONSOLE_BROWSER }
    foreach ($exe in @('Microsoft\Edge\Application\msedge.exe', 'Google\Chrome\Application\chrome.exe')) {
        foreach ($dir in @(${env:ProgramFiles(x86)}, $env:ProgramFiles, $env:LOCALAPPDATA)) {
            if ($dir -and (Test-Path -LiteralPath (Join-Path $dir $exe) -PathType Leaf)) { return (Join-Path $dir $exe) }
        }
    }
    return $null
}

function Get-SavedPlace([string]$Dir) {
    # Where the window was closed, see savedPlace() in open-browser.mjs.
    try {
        $text = [System.IO.File]::ReadAllText((Join-Path (Join-Path $Dir 'Default') 'Preferences'))
        $p = (ConvertFrom-Json $text).browser.app_window_placement.'127'.'0'.'0'.'1_/'
        if (-not $p) { return '' }
        $w = $p.right - $p.left; $h = $p.bottom - $p.top
        if ($w -lt 200 -or $h -lt 200 -or $w -gt 9999 -or $h -gt 9999) { return '' }
        if ($env:SUBAGENT_CONSOLE_SCREEN -match '^(-?\d+),(-?\d+),(\d+),(\d+)$') {
            $x = [int]$Matches[1]; $y = [int]$Matches[2]; $sw = [int]$Matches[3]; $sh = [int]$Matches[4]
            if ($p.left + $w - 80 -lt $x -or $p.left + 80 -gt $x + $sw -or $p.top -lt $y - 10 -or $p.top + 40 -gt $y + $sh) { return '' }
        }
        if ($p.maximized) { return 'max' }
        return ('{0},{1},{2},{3}' -f $w, $h, $p.left, $p.top)
    } catch { return '' }
}

function Open-Console([string]$Url) {
    # Returns the process of the window, or nothing when an ordinary browser tab was opened.
    if (-not $Tab -and $env:LOCALAPPDATA) {
        try {
            $exe = Find-AppBrowser
            if ($exe) {
                $dir = Join-Path $env:LOCALAPPDATA 'subagent-console-window'
                $place = Get-SavedPlace $dir
                if (-not $place) { $place = $env:SUBAGENT_CONSOLE_PLACE }
                if (-not $place) { $place = '460,900' }
                [void](New-Item -ItemType Directory -Path $dir -Force)
                [System.IO.File]::WriteAllText((Join-Path $dir 'subagent-console-window.txt'), "Size and place of the Subagent Console window. Safe to delete when it is closed.`r`n")
                $list = @(('--app=' + $Url), ('"--user-data-dir=' + $dir + '"'), '--no-first-run', '--no-default-browser-check', '--disable-background-mode', '--force-dark-mode')
                if ($place -eq 'max') { $list += '--start-maximized' }
                elseif ($place -match '^(\d{3,5}),(\d{3,5})(,(-?\d{1,5}),(-?\d{1,5}))?$') {
                    $list += ('--window-size=' + $Matches[1] + ',' + $Matches[2])
                    if ($Matches[3]) { $list += ('--window-position=' + $Matches[4] + ',' + $Matches[5]) }
                }
                return (Start-Process -FilePath $exe -ArgumentList $list -PassThru)
            }
        } catch { }
    }
    try { Start-Process $Url } catch { }
}

function Test-OurServer([int]$TestPort) {
    # Is the program on this port a Subagent Console (Node.js or mini) of this version that reads this
    # person's logs? Asks /api/health over a plain socket, so no proxy settings are involved.
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $task = $client.ConnectAsync('127.0.0.1', $TestPort)
        if (-not ($task.Wait(600) -and $client.Connected)) { return $false }
        $stream = $client.GetStream()
        $stream.ReadTimeout = 5000        # the mini server answers one request at a time and may be listing files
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
        foreach ($part in @(('"app":"' + $script:AppName + '"'), ('"version":"' + $script:Version + '"'), ('"user":"' + (Get-UserKey) + '"'))) {
            if (-not $text.Contains($part)) { return $false }
        }
        return $true
    } catch {
        return $false
    } finally {
        try { $client.Close() } catch { }
    }
}

# ------------------------------------------------------------------- main ---

Initialize-Roots

$app = $AppDir
if (-not $app) { $app = Join-Path $PSScriptRoot 'app' }
$app = [System.IO.Path]::GetFullPath($app)
$script:WebDir = Join-Path $app 'web'
$script:CoreDir = Join-Path $app 'core'
if (-not (Test-Path -LiteralPath (Join-Path $script:WebDir 'index.html') -PathType Leaf)) {
    Write-Host ('The files of the web page were not found (' + $script:WebDir + '). Was the whole folder unpacked?') -ForegroundColor Red
    exit 1
}
try {
    $manifest = Get-Content -LiteralPath (Join-Path (Join-Path $app '.claude-plugin') 'plugin.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $script:Version = [string]$manifest.version
} catch { }

$candidate = $script:DefaultPort
if ($Port -gt 0) { $candidate = $Port }
$server = $null
$tries = 0
while (-not $server) {
    try {
        $server = Start-TcpServer $candidate
    } catch {
        # Busy port, or a port Windows has reserved (Hyper-V / WSL exclusion ranges
        # give "access denied" instead of "in use").
        # Is it Subagent Console itself (started twice)? Then just show it.
        if (Test-OurServer $candidate) {
            $running = 'http://127.0.0.1:' + $candidate + '/'
            Write-Host ('Subagent Console for Claude is already running. The address is ' + $running) -ForegroundColor Green
            if (-not $NoOpen) { [void](Open-Console $running) }
            exit 0
        }
        # Something else, another version or another person's: try the next port.
        $tries++
        if ($tries -ge $script:PortTries) {
            Write-Host ('Port ' + $candidate + ' is in use by another program. Try another one, for example: -Port ' + ($candidate + 1)) -ForegroundColor Red
            Write-Host ('  ' + $_.Exception.Message) -ForegroundColor DarkGray
            exit 1
        }
        $candidate++
    }
}

$url = 'http://127.0.0.1:' + $candidate + '/'
Write-Host ''
Write-Host ('Subagent Console for Claude (built-in mini version) is running: ' + $url) -ForegroundColor Green
if ($script:Roots.Count -eq 0) {
    $shown = Join-Path (Get-HomeDir) '.claude'
    Write-Host ('No Claude folder with conversations found (' + $shown + '). Have you run Claude Code on this computer?') -ForegroundColor Yellow
} else {
    foreach ($r in $script:Roots | Select-Object -First 3) { Write-Host ('Reading from: ' + $r.Path) }
    if ($script:Roots.Count -gt 3) { Write-Host ('  ... +' + ($script:Roots.Count - 3)) }
}
$window = $null
if (-not $NoOpen) { $window = Open-Console $url }
if ($window) { Write-Host 'It stops by itself when you close the Subagent Console window (or press Ctrl+C here).' }
else { Write-Host 'Close this window or press Ctrl+C to stop.' }
Write-Host ''

try { Invoke-TcpLoop $server $candidate $window }
finally { try { $server.Stop() } catch { } }
