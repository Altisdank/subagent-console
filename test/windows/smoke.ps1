# Smoke test for the PowerShell scripts, meant for a real Windows machine (see
# .github/workflows/ci.yml): once with Windows PowerShell 5.1 and once with PowerShell 7.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File test\windows\smoke.ps1 -Shell powershell
#   pwsh       -NoProfile                         -File test/windows/smoke.ps1 -Shell pwsh
#
# Also runs under PowerShell 7 on Linux/macOS, without the .cmd and shortcut parts. Uses only
# invented transcripts in a temp folder. Keep it compatible with 5.1 and pure ASCII.
param(
    [string]$Shell = 'powershell',     # the PowerShell program to start the scripts with
    [int]$Port = 47900                 # first of seven ports
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$repo = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$isWin = ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
$node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
$utf8 = New-Object System.Text.UTF8Encoding $false
$script:Pass = 0; $script:Fail = 0

function Check([string]$Name, [bool]$Ok, [string]$Detail = '') {
    if ($Ok) { $script:Pass++; Write-Host ('PASS  ' + $Name) }
    else { $script:Fail++; Write-Host ('FAIL  ' + $Name + '  ' + $Detail) -ForegroundColor Red }
}
function Get-Http([string]$Url) {
    # Returns @{ Status; Type; Bytes; Text; Headers } without throwing on 4xx/5xx.
    $request = [System.Net.WebRequest]::Create($Url)
    $request.Proxy = $null
    $request.Timeout = 10000
    $response = $null
    try { $response = $request.GetResponse() }
    catch [System.Net.WebException] { $response = $_.Exception.Response; if (-not $response) { throw } }
    try {
        $memory = New-Object System.IO.MemoryStream
        $stream = $response.GetResponseStream()
        $buffer = New-Object byte[] 65536
        while (($n = $stream.Read($buffer, 0, $buffer.Length)) -gt 0) { $memory.Write($buffer, 0, $n) }
        $bytes = $memory.ToArray()
        return @{ Status = [int]$response.StatusCode; Type = $response.ContentType; Bytes = $bytes; Text = $utf8.GetString($bytes); Headers = $response.Headers }
    } finally { $response.Close() }
}
function Get-RawStatus([int]$ToPort, [string]$HeaderLines, [string]$Target = '/api/health') {
    # Status of a hand-made request over a socket, for headers an HTTP library will not send.
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $client.Connect('127.0.0.1', $ToPort)
        $stream = $client.GetStream(); $stream.ReadTimeout = 5000
        $bytes = [System.Text.Encoding]::ASCII.GetBytes("GET $Target HTTP/1.1`r`n$HeaderLines`r`nConnection: close`r`n`r`n")
        $stream.Write($bytes, 0, $bytes.Length)
        $buffer = New-Object byte[] 256
        $n = $stream.Read($buffer, 0, $buffer.Length)
        return [System.Text.Encoding]::ASCII.GetString($buffer, 0, $n).Split(' ')[1]
    } finally { $client.Close() }
}
function Wait-Health([int]$OnPort) {
    for ($i = 0; $i -lt 120; $i++) {
        try { $r = Get-Http ('http://127.0.0.1:' + $OnPort + '/api/health'); if ($r.Status -eq 200) { return $r.Text } } catch { }
        Start-Sleep -Milliseconds 250
    }
    return ''
}
$script:Started = @()
function Start-Logged([string]$Program, [string[]]$Arguments, [string]$LogName, [string]$InputFile = '') {
    $options = @{
        FilePath = $Program; ArgumentList = $Arguments; PassThru = $true
        RedirectStandardOutput = (Join-Path $work ($LogName + '.out.txt')); RedirectStandardError = (Join-Path $work ($LogName + '.err.txt'))
    }
    if ($InputFile) { $options['RedirectStandardInput'] = $InputFile }
    $process = Start-Process @options
    [void]$process.Handle          # without this, ExitCode stays empty in Windows PowerShell 5.1
    $script:Started += $process
    return $process
}
function Start-Script([string]$Script, [string[]]$Arguments, [string]$LogName, [string]$InputFile = '') {
    $all = @('-NoLogo', '-NoProfile')
    if ($isWin) { $all += @('-ExecutionPolicy', 'Bypass') }
    return Start-Logged $Shell ($all + @('-File', ('"' + $Script + '"')) + $Arguments) $LogName $InputFile
}
function Stop-Tree($Process) {
    if (-not $Process -or $Process.HasExited) { return }
    if ($isWin) { try { & taskkill.exe /PID $Process.Id /T /F 2>$null | Out-Null } catch { } }
    else { try { & pkill -P $Process.Id } catch { }; try { $Process.Kill() } catch { } }
    [void]$Process.WaitForExit(5000)
}

# ---- fixture: an invented Claude folder in a path with a space and Swedish letters
$work = Join-Path ([System.IO.Path]::GetTempPath()) ('subagent-console-test-' + [char]0xE5 + [char]0xE4 + [char]0xF6 + ' ' + [System.Guid]::NewGuid().ToString('N').Substring(0, 8))
$session = '11111111-2222-4333-8444-555555555555'
$claudeDir = Join-Path $work '.claude'
$projectDir = Join-Path (Join-Path $claudeDir 'projects') 'C--Users-Test-demo'
$subagents = Join-Path (Join-Path $projectDir $session) 'subagents'
[void](New-Item -ItemType Directory -Path $subagents -Force)
$line = '{"type":"user","message":{"content":"R' + [char]0xE4 + 'kna sm' + [char]0xF6 + 'rg' + [char]0xE5 + 'sar"}}' + "`n"
[System.IO.File]::WriteAllText((Join-Path $projectDir ($session + '.jsonl')), $line, $utf8)
$agentFile = Join-Path $subagents 'agent-a0123456789abcde1.jsonl'
[System.IO.File]::WriteAllText($agentFile, $line + $line, $utf8)
[System.IO.File]::WriteAllText((Join-Path $subagents 'agent-a0123456789abcde1.meta.json'), '{"description":"demo","finished":false}', $utf8)
$scripts = Join-Path (Join-Path (Join-Path $projectDir $session) 'workflows') 'scripts'
[void](New-Item -ItemType Directory -Path $scripts -Force)
[System.IO.File]::WriteAllText((Join-Path $scripts 'check-wf_1.js'), 'phase("one")', $utf8)
[System.IO.File]::WriteAllText((Join-Path $projectDir 'other.js'), 'secret', $utf8)
$agentRel = 'C--Users-Test-demo/' + $session + '/subagents/agent-a0123456789abcde1.jsonl'
$savedConfigDir = $env:CLAUDE_CONFIG_DIR
$env:CLAUDE_CONFIG_DIR = $claudeDir

try {
    Write-Host ('PowerShell under test: ' + $Shell + '   (this runner: ' + $PSVersionTable.PSVersion + ')')
    if ($env:CI) { Check 'Node.js is there, so nothing below is skipped' ([bool]$node) }

    # ---- 1. the files themselves
    foreach ($name in @('subagent-console.ps1', 'subagent-console-mini.ps1', 'install.ps1', 'Start-Subagent-Console.cmd')) {
        $bytes = [System.IO.File]::ReadAllBytes((Join-Path $repo $name))
        Check ($name + ' is pure ASCII') (@($bytes | Where-Object { $_ -gt 127 }).Count -eq 0)
    }
    $cr = @($bytes | Where-Object { $_ -eq 13 }).Count; $lf = @($bytes | Where-Object { $_ -eq 10 }).Count
    Check 'the .cmd file has CRLF line endings' ($cr -eq $lf -and $lf -gt 0)

    # ---- 2. mini server
    $mini = Start-Script (Join-Path $repo 'subagent-console-mini.ps1') @('-Port', $Port, '-NoOpen', '-NoDesktopScan') 'mini'
    $health = Wait-Health $Port
    Check 'mini server answers /api/health' ($health -match '"app":"subagent-console","mode":"mini"') $health
    if ($health) {
        $base = 'http://127.0.0.1:' + $Port
        $types = @{ '.html' = 'text/html; charset=utf-8'; '.mjs' = 'text/javascript; charset=utf-8'; '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json; charset=utf-8' }
        $wrong = @(); $served = 0
        foreach ($part in @(@('web', '/'), @('core', '/core/'))) {
            $dir = Join-Path (Join-Path $repo 'app') $part[0]
            foreach ($file in @(Get-ChildItem -LiteralPath $dir -Recurse -File)) {
                if (-not $types.ContainsKey($file.Extension)) { continue }
                $r = Get-Http ($base + $part[1] + $file.FullName.Substring($dir.Length + 1).Replace('\', '/'))
                $served++
                if ($r.Status -ne 200 -or $r.Type -ne $types[$file.Extension] -or $r.Bytes.Length -ne $file.Length) { $wrong += $file.Name }
            }
        }
        Check ('every web file is served with its type (' + $served + ' files)') ($served -gt 3 -and $wrong.Count -eq 0) ($wrong -join ', ')
        $page = Get-Http ($base + '/')
        Check 'the page has a strict security policy' ($page.Status -eq 200 -and $page.Headers['Content-Security-Policy'] -match "default-src 'none'")

        Check 'projects lists the fixture project' ((Get-Http ($base + '/api/raw/projects?root=0')).Text -match 'C--Users-Test-demo')
        Check 'sessions lists the session with 1 agent' ((Get-Http ($base + '/api/raw/sessions?root=0&project=C--Users-Test-demo')).Text -match '"agents":1')
        foreach ($query in @('', '&project=C--Users-Test-demo', ('&project=C--Users-Test-demo&session=' + $session))) {
            $tree = (Get-Http ($base + '/api/raw/tree?root=0' + $query)).Text
            $expected = 4 + [int](-not $query.Contains('session'))          # other.js is outside the session folder
            Check ('tree lists the files ' + $query) ([regex]::Matches($tree, '"path"').Count -eq $expected -and $tree.Contains('"' + $agentRel + '"')) $tree
        }
        $readUrl = $base + '/api/raw/read?root=0&path=' + [System.Uri]::EscapeDataString($agentRel)
        $disk = [System.IO.File]::ReadAllBytes($agentFile)
        $slice = Get-Http ($readUrl + '&offset=0&length=1048576')
        Check 'read returns the exact bytes of the file' ($slice.Status -eq 200 -and [System.Convert]::ToBase64String($slice.Bytes) -eq [System.Convert]::ToBase64String($disk))

        # A writer keeps the file open for appending (as Claude Code may do) while the server reads it.
        $writer = New-Object System.IO.FileStream($agentFile, [System.IO.FileMode]::Append, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
        try {
            $more = $utf8.GetBytes($line)
            $writer.Write($more, 0, $more.Length); $writer.Flush()
            $size = [string]($disk.Length + $more.Length)
            $tail = Get-Http ($readUrl + '&offset=' + $disk.Length + '&length=1048576')
            Check 'new bytes are readable while the file is open for writing' ($tail.Bytes.Length -eq $more.Length -and $tail.Headers['X-File-Size'] -eq $size) ('status ' + $tail.Status + ' ' + $tail.Text)
            $tree = (Get-Http ($base + '/api/raw/tree?root=0&project=C--Users-Test-demo&session=' + $session)).Text
            Check 'tree shows the size right now, not a stale folder listing' ($tree.Contains('"' + $agentRel + '","size":' + $size + ',')) $tree
        } finally { $writer.Dispose() }

        Check 'path traversal is refused' ((Get-Http ($base + '/api/raw/read?root=0&path=..%2F..%2Fsecret.json')).Status -eq 400)
        Check 'other file types are refused' ((Get-Http ($base + '/api/raw/read?root=0&path=C--Users-Test-demo%2Fx.exe')).Status -eq 403)
        $scriptUrl = $base + '/api/raw/read?root=0&path=C--Users-Test-demo%2F'
        Check 'a workflow script can be read' ((Get-Http ($scriptUrl + $session + '%2Fworkflows%2Fscripts%2Fcheck-wf_1.js')).Text -eq 'phase("one")')
        Check 'other scripts are refused' ((Get-Http ($scriptUrl + 'other.js')).Status -eq 403)
        Check 'files outside web and core are not served' ((Get-RawStatus $Port "Host: 127.0.0.1:$Port" '/core/%2e%2e/cli.mjs') -eq '404')
        Check 'a foreign Host header is refused (DNS rebinding)' ((Get-RawStatus $Port 'Host: evil.example') -eq '403')
        Check 'a cross-site request is refused' ((Get-RawStatus $Port "Host: 127.0.0.1:$Port`r`nSec-Fetch-Site: cross-site") -eq '403')

        # started again on the same port: it notices the running one and stops by itself
        $second = Start-Script (Join-Path $repo 'subagent-console-mini.ps1') @('-Port', $Port, '-NoOpen', '-NoDesktopScan') 'second'
        Check 'a second start notices the first and exits 0' ($second.WaitForExit(30000) -and $second.ExitCode -eq 0)
        # ... but not when it is another person's, or another version: then it takes the next port
        $newer = Join-Path $work 'newer'
        foreach ($dir in @('web', '.claude-plugin')) { [void](New-Item -ItemType Directory -Path (Join-Path $newer $dir) -Force) }
        [System.IO.File]::WriteAllText((Join-Path (Join-Path $newer 'web') 'index.html'), '<!doctype html>')
        [System.IO.File]::WriteAllText((Join-Path (Join-Path $newer '.claude-plugin') 'plugin.json'), '{"version":"99.0.0"}')
        $env:CLAUDE_CONFIG_DIR = Join-Path $work 'somebody else'
        $p = Start-Script (Join-Path $repo 'subagent-console-mini.ps1') @('-Port', $Port, '-NoOpen', '-NoDesktopScan') 'somebody'
        $env:CLAUDE_CONFIG_DIR = $claudeDir
        Check 'another person gets a console of their own' ([bool](Wait-Health ($Port + 1)))
        Stop-Tree $p
        $p = Start-Script (Join-Path $repo 'subagent-console-mini.ps1') @('-Port', $Port, '-NoOpen', '-NoDesktopScan', '-AppDir', ('"' + $newer + '"')) 'newer'
        Check 'another version starts beside the running one' ((Wait-Health ($Port + 1)) -match '"version":"99\.0\.0"')
        Stop-Tree $p
    }
    Stop-Tree $mini

    # ---- 3. launcher
    $launcher = Join-Path $repo 'subagent-console.ps1'
    $p = Start-Script $launcher @('-Port', ($Port + 1), '-NoOpen', '-Mini') 'launcher-mini'
    Check 'launcher -Mini starts the PowerShell server' ((Wait-Health ($Port + 1)) -match '"mode":"mini"')
    Stop-Tree $p
    if ($node) {
        $p = Start-Script $launcher @('-Port', ($Port + 2), '-NoOpen') 'launcher-node'
        $health = Wait-Health ($Port + 2)
        Check 'launcher starts the Node.js server' ($health -match '"app":"subagent-console"' -and $health -notmatch '"mode":"mini"') $health
        $second = Start-Script (Join-Path $repo 'subagent-console-mini.ps1') @('-Port', ($Port + 2), '-NoOpen', '-NoDesktopScan') 'mini-after-node'
        Check 'the mini server notices that the Node.js server runs' ($second.WaitForExit(30000) -and $second.ExitCode -eq 0)
        Stop-Tree $p; Stop-Tree $second
    } else { Write-Host 'SKIP  Node.js server and installer (node is not installed)' }
    if ($isWin) {
        $p = Start-Logged 'cmd.exe' @('/c', ('"' + (Join-Path $repo 'Start-Subagent-Console.cmd') + '"'), '-Port', ($Port + 3), '-NoOpen', '-Mini') 'cmd'
        Check 'Start-Subagent-Console.cmd starts the console' ([bool](Wait-Health ($Port + 3)))
        Stop-Tree $p
    }

    # ---- 4. -EnableThinking changes one setting, after a yes, and keeps a copy
    $settings = Join-Path $claudeDir 'settings.json'
    $old = "{`r`n  ""model"": ""opus"",`r`n  ""note"": ""r" + [char]0xE4 + "ksm" + [char]0xF6 + "rg" + [char]0xE5 + "s""`r`n}`r`n"
    foreach ($case in @(@('N', $old), @('Y', $old.Replace('  "model"', "  ""showThinkingSummaries"": true,`r`n  ""model""")))) {
        [System.IO.File]::WriteAllText($settings, $old, $utf8)
        $answer = Join-Path $work 'answer.txt'
        [System.IO.File]::WriteAllText($answer, $case[0] + "`r`n")
        $p = Start-Script $launcher @('-EnableThinking', '-ClaudeDir', ('"' + $claudeDir + '"')) ('thinking-' + $case[0]) $answer
        $done = $p.WaitForExit(30000)
        $copies = @(Get-ChildItem -LiteralPath $claudeDir -Filter 'settings.json.backup-*').Count
        Check ('-EnableThinking answered ' + $case[0]) ($done -and $p.ExitCode -eq 0 -and [System.IO.File]::ReadAllText($settings) -ceq $case[1] -and $copies -eq [int]($case[0] -eq 'Y')) ([System.IO.File]::ReadAllText($settings))
    }

    # A relative folder is the one the person sees in the prompt, not one that starts from where the program started.
    $bypass = @()
    if ($isWin) { $bypass = @('-ExecutionPolicy', 'Bypass') }
    $command = "Set-Location -LiteralPath '$work'; & '$launcher' -EnableThinking -ClaudeDir .claude"
    $text = (& $Shell -NoLogo -NoProfile @bypass -Command $command | Out-String)
    Check '-EnableThinking with a relative folder' ($text -match 'already on' -and $text.Contains('settings.json')) $text

    # ---- 5. installer, with a zip like the one GitHub makes, served from this computer
    if ($node) {
        # (GitHub's own zip has the same shape: one top folder)
        $web = Join-Path $work 'serve'
        $top = Join-Path $web 'subagent-console-main'
        [void](New-Item -ItemType Directory -Path $top -Force)
        foreach ($name in @('app', 'subagent-console.ps1', 'subagent-console-mini.ps1', 'install.ps1', 'Start-Subagent-Console.cmd')) { Copy-Item -LiteralPath (Join-Path $repo $name) -Destination $top -Recurse }
        Compress-Archive -Path $top -DestinationPath (Join-Path $web 'good.zip')
        $serve = Join-Path $web 'serve.cjs'
        [System.IO.File]::WriteAllText($serve, "const f=require('fs'),p=require('path');require('http').createServer((q,r)=>f.readFile(p.join(__dirname,p.basename(q.url)==='good.zip'?'good.zip':'subagent-console-main/install.ps1'),(e,d)=>{r.setHeader('content-type',q.url.endsWith('zip')?'application/zip':'text/plain; charset=utf-8');r.end(d)})).listen(" + ($Port + 4) + ",'127.0.0.1')")
        $server = Start-Logged $node.Path @('"' + $serve + '"') 'serve'
        Start-Sleep -Seconds 1
        $from = 'http://127.0.0.1:' + ($Port + 4)
        $target = Join-Path $work 'installed here'
        $noShortcut = ' -NoShortcut'
        if ($isWin -and $env:CI) { $noShortcut = '' }          # real shortcuts only on a throw-away machine
        $oneLiner = "& ([scriptblock]::Create((irm $from/install.ps1))) -ZipUrl '$from/good.zip' -InstallDir '$target' -NoStart"
        $run = @('-NoLogo', '-NoProfile', '-Command')
        if ($isWin) { $run = @('-NoLogo', '-NoProfile', '-ExecutionPolicy', 'Restricted', '-Command') }     # what a new Windows computer has
        # The line people paste. The "zip" is no zip here: that shows the message without starting anything.
        $text = (& $Shell ($run + "`$env:SUBAGENT_CONSOLE_ZIP_URL='$from/bad'; `$env:SUBAGENT_CONSOLE_INSTALL_DIR='$target'; irm $from/install.ps1 | iex; 'window still open'") | Out-String)
        Check 'irm | iex: a broken download is explained, nothing is installed' ($text -match '\(subagent-console\.ps1 ' -and $text -match 'window still open' -and -not (Test-Path -LiteralPath $target)) $text
        $text = (& $Shell ($run + "`$ExecutionContext.SessionState.LanguageMode='ConstrainedLanguage'; irm $from/install.ps1 | iex") | Out-String)
        Check 'a locked-down PowerShell: the installer says what to open instead' ($text -match 'standalone\.html in Edge or Chrome') $text
        [void](New-Item -ItemType Directory -Path $target)
        [System.IO.File]::WriteAllText((Join-Path $target 'mine.txt'), 'keep')
        $text = (& $Shell ($run + ($oneLiner + $noShortcut)) | Out-String)
        Check 'installer leaves a folder with other files alone' ((Test-Path -LiteralPath (Join-Path $target 'mine.txt')) -and $text -match 'leave it alone') $text
        # Somebody's own copy, for example a git clone, was not made by the installer either.
        [System.IO.File]::WriteAllText((Join-Path $target 'subagent-console.ps1'), '# mine')
        foreach ($option in @('', ' -Uninstall')) {
            $text = (& $Shell ($run + ($oneLiner + $noShortcut + $option)) | Out-String)
            Check ('installer' + $option + ' leaves a copy it did not make alone') ((Test-Path -LiteralPath (Join-Path $target 'mine.txt')) -and $text -match 'leave it alone') $text
        }
        Remove-Item -LiteralPath $target -Recurse
        $text = (& $Shell ($run + ($oneLiner + $noShortcut)) | Out-String)
        Check 'installer downloads and unpacks' ((Test-Path -LiteralPath (Join-Path $target 'app')) -and $text -match 'Done!') $text
        [System.IO.File]::WriteAllText((Join-Path $target 'OLD.txt'), 'old')
        [void](New-Item -ItemType Directory -Path ($target + '.new-0123abcd'))          # from an install that was stopped halfway
        $text = (& $Shell ($run + ($oneLiner + $noShortcut)) | Out-String)
        Check 'running it again replaces the old copy' (-not (Test-Path -LiteralPath (Join-Path $target 'OLD.txt')) -and (Test-Path -LiteralPath (Join-Path $target 'app')) -and @(Get-ChildItem -LiteralPath $work -Filter 'installed here*').Count -eq 1) $text
        if ($isWin) {
            # the way the installer and the shortcuts start it
            $p = Start-Process -FilePath (Join-Path $target 'Start-Subagent-Console.cmd') -ArgumentList @('-Port', ($Port + 5), '-NoOpen', '-Mini') -PassThru
            $script:Started += $p
        } else { $p = Start-Script (Join-Path $target 'subagent-console.ps1') @('-Port', ($Port + 5), '-NoOpen', '-Mini') 'installed' }
        Check 'the installed copy starts' ([bool](Wait-Health ($Port + 5)))
        if ($isWin) {
            foreach ($option in @('', ' -Uninstall')) {
                $text = (& $Shell ($run + ($oneLiner + $noShortcut + $option)) | Out-String)
                Check ('installer' + $option + ' while it runs: explained, and the copy stays whole') ($text -match 'Close the window' -and (Test-Path -LiteralPath (Join-Path $target 'app\web\index.html')) -and (Get-Http ('http://127.0.0.1:' + ($Port + 5) + '/')).Status -eq 200) $text
            }
        }
        Stop-Tree $p
        $shortcuts = @()
        if (-not $noShortcut) {
            foreach ($folder in @('Desktop', 'Programs')) {
                $dir = [System.Environment]::GetFolderPath($folder)
                if ($dir -and (Test-Path -LiteralPath $dir)) { $shortcuts += (Join-Path $dir 'Subagent Console for Claude.lnk') }
            }
            Check 'there is a place for shortcuts' ($shortcuts.Count -gt 0)
        }
        foreach ($lnk in $shortcuts) {
            $goes = ''
            if (Test-Path -LiteralPath $lnk) { $goes = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk).TargetPath }
            Check ('shortcut ' + $lnk) ($goes -like '*installed here\Start-Subagent-Console.cmd') $goes
        }
        $text = (& $Shell ($run + ($oneLiner + $noShortcut + ' -Uninstall')) | Out-String)
        Check '-Uninstall removes everything' (@(Get-ChildItem -LiteralPath $work -Filter 'installed here*').Count -eq 0 -and @($shortcuts | Where-Object { Test-Path -LiteralPath $_ }).Count -eq 0) $text
        Stop-Tree $server
    }
} finally {
    foreach ($p in $script:Started) { Stop-Tree $p }
    $env:CLAUDE_CONFIG_DIR = $savedConfigDir
    foreach ($log in @(Get-ChildItem -LiteralPath $work -Filter '*.err.txt' -ErrorAction SilentlyContinue)) {
        $text = [System.IO.File]::ReadAllText($log.FullName)
        if ($text.Trim()) { Write-Host ('--- ' + $log.Name); Write-Host $text }
    }
    Start-Sleep -Milliseconds 300
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host ('RESULT pass=' + $script:Pass + ' fail=' + $script:Fail)
if ($script:Fail -gt 0) { exit 1 }
exit 0
