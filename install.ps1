# Subagent Console - installer for Windows (also runs on macOS/Linux with PowerShell 7).
#
#   irm https://raw.githubusercontent.com/OWNER/subagent-console/main/install.ps1 | iex
#
# What it does:
#   1. downloads the repository as a zip file from GitHub (no git, no Node.js needed)
#   2. unpacks it to %LOCALAPPDATA%\subagent-console\app  (replaces an older copy)
#   3. creates the shortcut "Subagent Console" on the desktop and in the Start menu
#   4. starts Subagent Console
#
# With options (the script is then run as a script block):
#   & ([scriptblock]::Create((irm https://raw.githubusercontent.com/OWNER/subagent-console/main/install.ps1))) -NoStart
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
#
# Rules for this file: pure ASCII (it is executed from a downloaded string and by
# Windows PowerShell 5.1), no "exit" (it would close the user's PowerShell window
# when run through iex), everything inside one script block so nothing leaks
# into the user's session.

& {
    param(
        # GitHub repository "owner/name".
        [string]$Repo = '',
        # Branch or tag to install.
        [string]$Ref = 'main',
        # Where to install. Default: %LOCALAPPDATA%\subagent-console
        [string]$InstallDir = '',
        # Download this zip file instead of the GitHub one (for tests / mirrors).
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

    $defaultRepo = 'OWNER/subagent-console'      # <- replaced with the real owner when the repository is published
    $appTitle = 'Subagent Console'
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
        download  = @{ sv = 'H\u00e4mtar Subagent Console fr\u00e5n {0} ...'; en = 'Downloading Subagent Console from {0} ...' }
        unpack    = @{ sv = 'Packar upp till {0} ...'; en = 'Unpacking to {0} ...' }
        shortcut  = @{ sv = 'Skapade genv\u00e4gen "{0}" p\u00e5 skrivbordet och i Start-menyn.'; en = 'Created the shortcut "{0}" on the desktop and in the Start menu.' }
        done      = @{
            sv = 'Klart! Starta Subagent Console n\u00e4r du vill med genv\u00e4gen "{0}".'
            en = 'Done! Start Subagent Console any time with the shortcut "{0}".'
        }
        donefile  = @{ sv = 'Klart! Starta med: {0}'; en = 'Done! Start it with: {0}' }
        starting  = @{ sv = 'Startar Subagent Console i ett nytt f\u00f6nster ...'; en = 'Starting Subagent Console in a new window ...' }
        norepo    = @{
            sv = 'Installationsskriptet vet inte vilket GitHub-konto det ska h\u00e4mta fr\u00e5n. Ange det s\u00e5 h\u00e4r: -Repo konto/subagent-console'
            en = 'The installer does not know which GitHub account to download from. Pass it like this: -Repo account/subagent-console'
        }
        dlfail    = @{
            sv = 'Kunde inte h\u00e4mta {0}. Kontrollera internetanslutningen. Om GitHub-repot \u00e4r privat fungerar inte den h\u00e4r installationen - ladda d\u00e5 ner zip-filen fr\u00e5n GitHub-sidan n\u00e4r du \u00e4r inloggad.'
            en = 'Could not download {0}. Check your internet connection. If the GitHub repository is private this installer cannot work - download the zip file from the GitHub page while signed in instead.'
        }
        badzip    = @{
            sv = 'Den nedladdade filen inneh\u00e5ller inte Subagent Console ({0} saknas).'
            en = 'The downloaded file does not contain Subagent Console ({0} is missing).'
        }
        inuse     = @{
            sv = 'Kunde inte byta ut den gamla versionen i {0}. St\u00e4ng Subagent Console-f\u00f6nstret och k\u00f6r installationen igen.'
            en = 'Could not replace the old version in {0}. Close the Subagent Console window and run the installer again.'
        }
        removed   = @{ sv = 'Subagent Console \u00e4r borttaget fr\u00e5n {0}.'; en = 'Subagent Console was removed from {0}.' }
        notfound  = @{ sv = 'Hittar ingen installation i {0}.'; en = 'No installation found in {0}.' }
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
    $app = Join-Path $base 'app'
    $shortcutDirs = @()
    if ($isWin -and -not $NoShortcut) {
        $shortcutDirs += [System.Environment]::GetFolderPath('Desktop')     # follows a desktop moved to OneDrive
        $shortcutDirs += [System.Environment]::GetFolderPath('Programs')    # Start menu
    }
    $shortcutName = $appTitle + '.lnk'

    # ---- uninstall
    if ($Uninstall) {
        foreach ($dir in $shortcutDirs) {
            if (-not $dir) { continue }
            $lnk = Join-Path $dir $shortcutName
            if (Test-Path -LiteralPath $lnk) { Remove-Item -LiteralPath $lnk -Force -ErrorAction SilentlyContinue }
        }
        if (Test-Path -LiteralPath $base) {
            try { Remove-Item -LiteralPath $base -Recurse -Force }
            catch { Fail (Say 'inuse' @($base)) $_; return }
            Write-Host (Say 'removed' @($base)) -ForegroundColor Green
        } else {
            Write-Host (Say 'notfound' @($base))
        }
        return
    }

    # ---- download
    $source = $ZipUrl
    if (-not $source) { $source = $env:SUBAGENT_CONSOLE_ZIP_URL }
    if (-not $source) {
        $repoName = $Repo
        if (-not $repoName) { $repoName = $env:SUBAGENT_CONSOLE_REPO }
        if (-not $repoName) { $repoName = $defaultRepo }
        if ($repoName -notmatch '^[A-Za-z0-9][A-Za-z0-9-]*/[A-Za-z0-9._-]+$' -or $repoName.StartsWith('OWNER/', [System.StringComparison]::Ordinal)) {
            Fail (Say 'norepo'); return
        }
        $source = 'https://codeload.github.com/' + $repoName + '/zip/refs/heads/' + $Ref
        if ($Ref -match '^v?\d+\.\d+') { $source = 'https://codeload.github.com/' + $repoName + '/zip/refs/tags/' + $Ref }
    }
    # Windows PowerShell 5.1 on old Windows 10 builds may not offer TLS 1.2 by default; GitHub needs it.
    # (0 = "let Windows decide", which already includes TLS 1.2 - leave that alone.)
    try {
        $protocols = [int][System.Net.ServicePointManager]::SecurityProtocol
        $tls12 = [int][System.Net.SecurityProtocolType]::Tls12
        if ($protocols -ne 0 -and ($protocols -band $tls12) -eq 0) {
            [System.Net.ServicePointManager]::SecurityProtocol = [System.Net.SecurityProtocolType]($protocols -bor $tls12)
        }
    } catch { }

    $work = Join-Path ([System.IO.Path]::GetTempPath()) ('subagent-console-' + [System.Guid]::NewGuid().ToString('N'))
    $zip = Join-Path $work 'download.zip'
    $unpacked = Join-Path $work 'unpacked'
    [void](New-Item -ItemType Directory -Path $unpacked -Force)
    try {
        Write-Host (Say 'download' @($source))
        try { Invoke-WebRequest -Uri $source -OutFile $zip -UseBasicParsing }
        catch { Fail (Say 'dlfail' @($source)) $_; return }

        Write-Host (Say 'unpack' @($app))
        Expand-Archive -LiteralPath $zip -DestinationPath $unpacked -Force
        # A GitHub zip has one top folder "<repo>-<ref>"; accept a flat zip too.
        $top = $unpacked
        $children = @(Get-ChildItem -LiteralPath $unpacked -Force)
        if ($children.Count -eq 1 -and $children[0].PSIsContainer) { $top = $children[0].FullName }
        if (-not (Test-Path -LiteralPath (Join-Path $top $launcherName) -PathType Leaf)) {
            Fail (Say 'badzip' @($launcherName)); return
        }

        # ---- swap the new copy in
        [void](New-Item -ItemType Directory -Path $base -Force)
        foreach ($stale in @(Get-ChildItem -LiteralPath $base -Directory -Filter 'app.old-*' -ErrorAction SilentlyContinue)) {
            Remove-Item -LiteralPath $stale.FullName -Recurse -Force -ErrorAction SilentlyContinue
        }
        $old = $null
        if (Test-Path -LiteralPath $app) {
            $old = Join-Path $base ('app.old-' + [System.Guid]::NewGuid().ToString('N'))
            try { Move-Item -LiteralPath $app -Destination $old }
            catch { Fail (Say 'inuse' @($app)) $_; return }
        }
        try {
            Move-Item -LiteralPath $top -Destination $app
        } catch {
            # Move-Item cannot move a folder to another drive in Windows PowerShell 5.1: copy instead.
            Copy-Item -LiteralPath $top -Destination $app -Recurse -Force
        }
        if ($old) { Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue }
        $stamp = '{"repo":"' + $Repo + '","ref":"' + $Ref + '","installedUtc":"' + [System.DateTime]::UtcNow.ToString('s') + 'Z"}'
        [System.IO.File]::WriteAllText((Join-Path $base 'install.json'), $stamp)
    } finally {
        Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
    }

    $launcher = Join-Path $app $launcherName

    # ---- shortcuts (Windows only)
    $firstShortcut = $null
    if ($shortcutDirs.Count -gt 0) {
        $powershellExe = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
        if (-not (Test-Path -LiteralPath $powershellExe)) { $powershellExe = 'powershell.exe' }
        try {
            $shell = New-Object -ComObject WScript.Shell
            foreach ($dir in $shortcutDirs) {
                if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { continue }
                $lnk = Join-Path $dir $shortcutName
                $shortcut = $shell.CreateShortcut($lnk)
                $shortcut.TargetPath = $powershellExe
                $shortcut.Arguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $launcher + '"'
                $shortcut.WorkingDirectory = $app
                $shortcut.Description = 'Subagent Console - see every Claude Code subagent'
                $icon = Join-Path $app 'web\favicon.ico'
                if (Test-Path -LiteralPath $icon) { $shortcut.IconLocation = $icon }
                $shortcut.Save()
                if (-not $firstShortcut) { $firstShortcut = $lnk }
            }
            if ($firstShortcut) { Write-Host (Say 'shortcut' @($appTitle)) }
        } catch {
            Write-Host ('  (shortcut not created: ' + $_.Exception.Message + ')') -ForegroundColor DarkGray
        }
    }

    Write-Host ''
    if ($firstShortcut) { Write-Host (Say 'done' @($appTitle)) -ForegroundColor Green }
    else { Write-Host (Say 'donefile' @($launcher)) -ForegroundColor Green }

    # ---- start
    if (-not $NoStart -and $isWin) {
        Write-Host (Say 'starting')
        if ($firstShortcut) { Start-Process -FilePath $firstShortcut }
        else {
            Start-Process -FilePath 'powershell.exe' -WorkingDirectory $app -ArgumentList ('-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + $launcher + '"')
        }
    }
} @args
