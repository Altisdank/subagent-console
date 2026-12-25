# Subagent Console for Claude - installer for Windows (also runs on macOS/Linux with PowerShell 7).
#
#   irm https://raw.githubusercontent.com/Altisdank/subagent-console/main/install.ps1 | iex
#
# What it does (no administrator rights, no git and no Node.js needed):
#   1. downloads the repository as a zip file from GitHub
#   2. unpacks it to %LOCALAPPDATA%\subagent-console  (replaces an older copy)
#   3. creates the shortcut "Subagent Console for Claude" on the desktop and in the Start menu
#   4. starts it
# Run the same line again to update.
#
# With options (the script is then run as a script block):
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/Altisdank/subagent-console/main/install.ps1))) -Uninstall
#
# Rules for this file: pure ASCII (it is executed from a downloaded string and by
# Windows PowerShell 5.1), no "exit" (it would close the user's PowerShell window
# when run through iex), everything inside one script block so nothing leaks
# into the user's session.

& {
    param(
        # Branch or tag to install.
        [string]$Ref = 'main',
        # Where to install. Default: %LOCALAPPDATA%\subagent-console
        [string]$InstallDir = '',
        # Download this zip file instead of the GitHub one (for tests).
        [string]$ZipUrl = '',
        [switch]$NoStart,
        [switch]$NoShortcut,
        [switch]$Uninstall
    )

    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'   # the progress bar makes downloads very slow in Windows PowerShell 5.1

    # A locked-down PowerShell (AppLocker / App Control / company policy) cannot run this installer.
    # (Only operations that are allowed in ConstrainedLanguage mode are used here.)
    if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
        $mode = $ExecutionContext.SessionState.LanguageMode
        Write-Host ''
        Write-Host ('PowerShell is locked down on this computer (language mode: {0}), so the installer cannot run here.' -f $mode)
        Write-Host 'Download the zip file from the GitHub page instead (Code > Download ZIP) and unpack it.'
        Write-Host 'Then open app\web\standalone.html in Edge or Chrome.'
        Write-Host ''
        return
    }

    $appTitle = 'Subagent Console for Claude'
    $launcherName = 'subagent-console.ps1'
    # Written into every folder this installer makes. Only a folder with this file is replaced or removed.
    $markerName = 'subagent-console-install.txt'
    $isWin = ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)

    function Fail([string]$Message, $ErrorRecord = $null) {
        Write-Host ''
        Write-Host $Message -ForegroundColor Red
        if ($ErrorRecord) { Write-Host ('  ' + $ErrorRecord.Exception.GetBaseException().Message) -ForegroundColor DarkGray }
        Write-Host ''
    }
    function Fail-InUse([string]$Verb, $ErrorRecord) {
        Fail ('Could not ' + $Verb + ' ' + $base + '. Close the window where ' + $appTitle + ' is running, and any other window that has the folder open. Then try again.') $ErrorRecord
    }
    function Rename-Folder([string]$From, [string]$To) {
        # All or nothing, also when a program has the folder open. A virus scanner may hold on to
        # files that were just written, and the console stops some 5 seconds after its window was closed:
        # keep trying for 10 seconds.
        for ($try = 1; ; $try++) {
            try { [System.IO.Directory]::Move($From, $To); return }
            catch { if ($try -ge 26) { throw }; Start-Sleep -Milliseconds 400 }
        }
    }
    function Remove-Leftovers {
        # The old copy, and folders that an earlier run could not delete or left behind when it was stopped.
        $pattern = '^' + [regex]::Escape((Split-Path -Leaf $base)) + '\.(old|new)-[0-9a-f]{8}$'
        foreach ($dir in @(Get-ChildItem -LiteralPath (Split-Path -Parent $base) -Directory -Force -ErrorAction SilentlyContinue)) {
            if ($dir.Name -match $pattern) { Remove-Item -LiteralPath $dir.FullName -Recurse -Force -ErrorAction SilentlyContinue }
        }
    }

    # ---- where things go
    $base = $InstallDir
    if (-not $base) { $base = $env:SUBAGENT_CONSOLE_INSTALL_DIR }
    if (-not $base) {
        $local = $env:LOCALAPPDATA
        if (-not $local) { $local = [System.Environment]::GetFolderPath('LocalApplicationData') }
        $base = Join-Path $local 'subagent-console'
    }
    $base = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($base).TrimEnd('\', '/')
    $launcher = Join-Path $base $launcherName
    # The shortcuts open the .cmd file: unlike the .ps1 it keeps the window open when something goes wrong.
    if ($isWin) { $starter = Join-Path $base 'Start-Subagent-Console.cmd' } else { $starter = $launcher }
    $shortcutDirs = @()
    if ($isWin -and -not $NoShortcut) {
        $shortcutDirs += [System.Environment]::GetFolderPath('Desktop')     # follows a desktop moved to OneDrive
        $shortcutDirs += [System.Environment]::GetFolderPath('Programs')    # Start menu
    }
    $id = [System.Guid]::NewGuid().ToString('N').Substring(0, 8)
    $old = $base + '.old-' + $id
    $hasOld = Test-Path -LiteralPath $base
    if ($hasOld -and -not (Test-Path -LiteralPath (Join-Path $base $markerName) -PathType Leaf) -and @(Get-ChildItem -LiteralPath $base -Force).Count -gt 0) {
        Fail ('The folder ' + $base + ' was not made by this installer, so I leave it alone.'); return
    }

    # ---- uninstall
    if ($Uninstall) {
        if ($hasOld) {
            try { Rename-Folder $base $old }          # first, so that a folder in use stays whole
            catch { Fail-InUse 'remove' $_; return }
        }
        Remove-Leftovers
        foreach ($dir in $shortcutDirs) {
            if ($dir) { Remove-Item -LiteralPath (Join-Path $dir ($appTitle + '.lnk')) -Force -ErrorAction SilentlyContinue }
        }
        # size and place of the console's window (made by the launcher, with a file of its own in it)
        $windowDir = Join-Path (Split-Path -Parent $base) 'subagent-console-window'
        if (-not $InstallDir -and $isWin -and (Test-Path -LiteralPath (Join-Path $windowDir 'subagent-console-window.txt') -PathType Leaf)) {
            Remove-Item -LiteralPath $windowDir -Recurse -Force -ErrorAction SilentlyContinue
        }
        if ($hasOld) { Write-Host ($appTitle + ' was removed from ' + $base) -ForegroundColor Green }
        else { Write-Host ('No installation found in ' + $base) }
        return
    }

    # ---- download
    $source = $ZipUrl
    if (-not $source) { $source = $env:SUBAGENT_CONSOLE_ZIP_URL }
    if (-not $source) { $source = 'https://codeload.github.com/Altisdank/subagent-console/zip/' + $Ref }
    # Windows PowerShell 5.1 on old Windows 10 builds may not offer TLS 1.2 by default; GitHub needs it.
    # (0 = "let Windows decide", which already includes TLS 1.2 - leave that alone.)
    try {
        $protocols = [int][System.Net.ServicePointManager]::SecurityProtocol
        $tls12 = [int][System.Net.SecurityProtocolType]::Tls12
        if ($protocols -ne 0 -and ($protocols -band $tls12) -eq 0) {
            [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]($protocols -bor $tls12)
        }
    } catch { }

    # The work folder is next to the install folder: the same drive, so the swap below is two renames.
    $work = $base + '.new-' + $id
    $zip = Join-Path $work 'download.zip'
    $unpacked = Join-Path $work 'unpacked'
    [void](New-Item -ItemType Directory -Path $work -Force)
    $badZip = 'The downloaded file does not contain ' + $appTitle + ' (' + $launcherName + ' is missing).'
    try {
        Write-Host ('Downloading ' + $appTitle + ' from ' + $source + ' ...')
        try { Invoke-WebRequest -Uri $source -OutFile $zip -UseBasicParsing }
        catch { Fail ('Could not download ' + $source + '. Check your internet connection and try again.') $_; return }

        Write-Host ('Unpacking to ' + $base + ' ...')
        # Not Expand-Archive: that is a script module, and Windows does not allow scripts unless the person has turned them on.
        try {
            Add-Type -AssemblyName System.IO.Compression.FileSystem
            [System.IO.Compression.ZipFile]::ExtractToDirectory($zip, $unpacked)
        }
        catch { Fail $badZip $_; return }
        # A GitHub zip has one top folder "<repo>-<ref>"; accept a flat zip too.
        $top = $unpacked
        $children = @(Get-ChildItem -LiteralPath $unpacked -Force)
        if ($children.Count -eq 1 -and $children[0].PSIsContainer) { $top = $children[0].FullName }
        if (-not (Test-Path -LiteralPath (Join-Path $top $launcherName) -PathType Leaf)) {
            Fail $badZip; return
        }

        [System.IO.File]::WriteAllText((Join-Path $top $markerName),
            "This folder was made by the installer of $appTitle. It is replaced when you update`r`nand deleted when you uninstall, so keep your own files somewhere else.`r`n")

        # ---- swap the new copy in; on any problem the old one goes back
        if ($hasOld) {
            try { Rename-Folder $base $old }
            catch { Fail-InUse 'replace' $_; return }
        }
        try { Rename-Folder $top $base }
        catch {
            $problem = $_
            if ($hasOld) { Rename-Folder $old $base }
            Fail ('Could not put the new files in ' + $base + '. A virus scanner may be busy with them. Wait a minute and try again.') $problem; return
        }
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }
    Remove-Leftovers

    # ---- shortcuts (Windows only)
    $places = @()
    foreach ($dir in $shortcutDirs) {
        if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { continue }
        try {
            $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $dir ($appTitle + '.lnk')))
            $shortcut.TargetPath = $starter
            $shortcut.WorkingDirectory = $base
            $shortcut.Description = $appTitle
            $shortcut.WindowStyle = 7                  # the black window starts minimized; the console has its own
            $icon = Join-Path $base 'app\icon.ico'
            if (Test-Path -LiteralPath $icon) { $shortcut.IconLocation = $icon }
            $shortcut.Save()
            if ($dir -eq $shortcutDirs[0]) { $places += 'on the desktop' } else { $places += 'in the Start menu' }
        } catch {
            # for example "Controlled folder access" in Windows Security, which protects the desktop
            Write-Host ('  (no shortcut in ' + $dir + ': ' + $_.Exception.GetBaseException().Message + ')') -ForegroundColor DarkGray
        }
    }

    Write-Host ''
    if ($places.Count -gt 0) { Write-Host ('Done! Next time, start it with the shortcut "' + $appTitle + '" ' + ($places -join ' or ') + '.') -ForegroundColor Green }
    else { Write-Host ('Done! Start it with: ' + $starter) -ForegroundColor Green }

    # ---- start
    if (-not $NoStart -and $isWin) {
        Write-Host ('Starting ... If no window shows up, look in the taskbar: a minimized window called "' + $appTitle + '" tells why.')
        Start-Process -FilePath $starter -WorkingDirectory $base -WindowStyle Minimized
    }
} @args
