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
        [switch]$Uninstall,
        [ValidateSet('auto', 'sv', 'en')][string]$Lang = 'auto'
    )

    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'   # the progress bar makes downloads very slow in Windows PowerShell 5.1

    # A locked-down PowerShell (AppLocker / App Control / company policy) cannot run this installer.
    # (Only operations that are allowed in ConstrainedLanguage mode are used here.)
    if ($ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
        $mode = $ExecutionContext.SessionState.LanguageMode
        Write-Host ''
        Write-Host ([regex]::Unescape('PowerShell \u00e4r l\u00e5st p\u00e5 den h\u00e4r datorn (spr\u00e5kl\u00e4ge: {0}), s\u00e5 installationen kan inte k\u00f6ras h\u00e4r.') -f $mode)
        Write-Host ([regex]::Unescape('Ladda ner zip-filen fr\u00e5n GitHub-sidan i st\u00e4llet (Code > Download ZIP).'))
        Write-Host ''
        Write-Host ('PowerShell is locked down on this computer (language mode: {0}), so the installer cannot run here.' -f $mode)
        Write-Host 'Download the zip file from the GitHub page instead (Code > Download ZIP).'
        Write-Host ''
        return
    }

    $appTitle = 'Subagent Console for Claude'
    $launcherName = 'subagent-console.ps1'

    function U([string]$Text) { return [regex]::Unescape($Text) }

    $isWin = ([System.Environment]::OSVersion.Platform -eq [System.PlatformID]::Win32NT)
    $uiLang = $Lang
    if ($uiLang -eq 'auto') {
        $uiLang = 'en'
        $names = @()
        try { $names += (Get-UICulture).Name } catch { }
        try { $names += (Get-Culture).Name } catch { }
        foreach ($n in $names) { if ($n -like 'sv*') { $uiLang = 'sv' } }
    }
    $messages = @{
        download = @{ sv = 'H\u00e4mtar Subagent Console for Claude fr\u00e5n {0} ...'; en = 'Downloading Subagent Console for Claude from {0} ...' }
        unpack   = @{ sv = 'Packar upp i {0} ...'; en = 'Unpacking to {0} ...' }
        done     = @{
            sv = 'Klart! N\u00e4sta g\u00e5ng startar du med genv\u00e4gen "{0}" p\u00e5 skrivbordet eller i Start-menyn.'
            en = 'Done! Next time, start it with the shortcut "{0}" on the desktop or in the Start menu.'
        }
        donefile = @{ sv = 'Klart! Starta med: {0}'; en = 'Done! Start it with: {0}' }
        starting = @{ sv = 'Startar i ett nytt f\u00f6nster ...'; en = 'Starting in a new window ...' }
        dlfail   = @{
            sv = 'Kunde inte h\u00e4mta {0}. Kolla att du har internet och f\u00f6rs\u00f6k igen.'
            en = 'Could not download {0}. Check your internet connection and try again.'
        }
        badzip   = @{
            sv = 'Den nedladdade filen inneh\u00e5ller inte Subagent Console for Claude ({0} saknas).'
            en = 'The downloaded file does not contain Subagent Console for Claude ({0} is missing).'
        }
        foreign  = @{
            sv = 'Mappen {0} inneh\u00e5ller n\u00e5got annat \u00e4n Subagent Console for Claude, s\u00e5 jag r\u00f6r den inte.'
            en = 'The folder {0} holds something other than Subagent Console for Claude, so I leave it alone.'
        }
        inuse    = @{
            sv = 'Kunde inte byta ut {0}. St\u00e4ng f\u00f6nstret d\u00e4r Subagent Console for Claude k\u00f6rs och f\u00f6rs\u00f6k igen.'
            en = 'Could not replace {0}. Close the window where Subagent Console for Claude is running and try again.'
        }
        removed  = @{ sv = 'Subagent Console for Claude \u00e4r borttaget fr\u00e5n {0}.'; en = 'Subagent Console for Claude was removed from {0}.' }
        notfound = @{ sv = 'Hittar ingen installation i {0}.'; en = 'No installation found in {0}.' }
    }
    function Say([string]$Id, [object[]]$FormatArgs = @()) {
        $template = U $messages[$Id][$uiLang]
        if ($FormatArgs.Count -gt 0) { return ($template -f $FormatArgs) }
        return $template
    }
    function Fail([string]$Message, $ErrorRecord = $null) {
        Write-Host ''
        Write-Host $Message -ForegroundColor Red
        if ($ErrorRecord) { Write-Host ('  ' + $ErrorRecord.Exception.Message) -ForegroundColor DarkGray }
        Write-Host ''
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
    # An existing folder is only ever replaced or removed when it is an earlier copy (or empty).
    $hasOld = Test-Path -LiteralPath $base
    if ($hasOld -and -not (Test-Path -LiteralPath $launcher -PathType Leaf) -and @(Get-ChildItem -LiteralPath $base -Force).Count -gt 0) {
        Fail (Say 'foreign' @($base)); return
    }

    # ---- uninstall
    if ($Uninstall) {
        if (-not $hasOld) { Write-Host (Say 'notfound' @($base)); return }
        try { Remove-Item -LiteralPath $base -Recurse -Force }
        catch { Fail (Say 'inuse' @($base)) $_; return }
        foreach ($dir in $shortcutDirs) {
            if ($dir) { Remove-Item -LiteralPath (Join-Path $dir ($appTitle + '.lnk')) -Force -ErrorAction SilentlyContinue }
        }
        Write-Host (Say 'removed' @($base)) -ForegroundColor Green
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
    $id = [System.Guid]::NewGuid().ToString('N').Substring(0, 8)
    $work = $base + '.new-' + $id
    $old = $base + '.old-' + $id
    $zip = Join-Path $work 'download.zip'
    $unpacked = Join-Path $work 'unpacked'
    [void](New-Item -ItemType Directory -Path $unpacked -Force)
    try {
        Write-Host (Say 'download' @($source))
        try { Invoke-WebRequest -Uri $source -OutFile $zip -UseBasicParsing }
        catch { Fail (Say 'dlfail' @($source)) $_; return }

        Write-Host (Say 'unpack' @($base))
        try { Expand-Archive -LiteralPath $zip -DestinationPath $unpacked -Force -ErrorAction Stop }
        catch { Fail (Say 'badzip' @($launcherName)) $_; return }
        # A GitHub zip has one top folder "<repo>-<ref>"; accept a flat zip too.
        $top = $unpacked
        $children = @(Get-ChildItem -LiteralPath $unpacked -Force)
        if ($children.Count -eq 1 -and $children[0].PSIsContainer) { $top = $children[0].FullName }
        if (-not (Test-Path -LiteralPath (Join-Path $top $launcherName) -PathType Leaf)) {
            Fail (Say 'badzip' @($launcherName)); return
        }

        # ---- swap the new copy in; on any problem the old one goes back
        if ($hasOld) {
            try { Move-Item -LiteralPath $base -Destination $old }
            catch { Fail (Say 'inuse' @($base)) $_; return }
        }
        try { Move-Item -LiteralPath $top -Destination $base }
        catch {
            if ($hasOld) { Move-Item -LiteralPath $old -Destination $base }
            Fail (Say 'inuse' @($base)) $_; return
        }
        if ($hasOld) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }

    # ---- shortcuts (Windows only)
    $firstShortcut = $null
    if ($shortcutDirs.Count -gt 0) {
        try {
            $shell = New-Object -ComObject WScript.Shell
            foreach ($dir in $shortcutDirs) {
                if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { continue }
                $lnk = Join-Path $dir ($appTitle + '.lnk')
                $shortcut = $shell.CreateShortcut($lnk)
                $shortcut.TargetPath = $starter
                $shortcut.WorkingDirectory = $base
                $shortcut.Description = $appTitle
                $icon = Join-Path $base 'app\icon.ico'
                if (Test-Path -LiteralPath $icon) { $shortcut.IconLocation = $icon }
                $shortcut.Save()
                if (-not $firstShortcut) { $firstShortcut = $lnk }
            }
        } catch {
            Write-Host ('  (shortcut not created: ' + $_.Exception.Message + ')') -ForegroundColor DarkGray
        }
    }

    Write-Host ''
    if ($firstShortcut) { Write-Host (Say 'done' @($appTitle)) -ForegroundColor Green }
    else { Write-Host (Say 'donefile' @($starter)) -ForegroundColor Green }

    # ---- start
    if (-not $NoStart -and $isWin) {
        Write-Host (Say 'starting')
        Start-Process -FilePath $starter -WorkingDirectory $base
    }
} @args
