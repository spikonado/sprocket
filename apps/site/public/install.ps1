# irm https://usesprocket.dev/install.ps1 | iex
& {
    $ErrorActionPreference = 'Stop'
    if ([Environment]::OSVersion.Platform -ne 'Win32NT' -or $env:PROCESSOR_ARCHITECTURE -ne 'AMD64') {
        throw 'Run this installer in 64-bit PowerShell on Windows x64.'
    }

    # Keep the updater locally even when the installer was piped to iex.
    $update = {
        param([ValidateSet('setup', 'check', 'install')]$action, $root = $PSScriptRoot)
        $ErrorActionPreference = 'Stop'
        $ProgressPreference = 'SilentlyContinue'
        $registry = 'https://registry.npmjs.org'
        $native = '@spikonado/sprocket-win32-x64-msvc'
        $tar = "$env:SystemRoot\System32\tar.exe"

        function Expand-Package($manifest, $name, $destination, $member) {
            $url = "$registry/$name/-/$($name.Split('/')[-1])-$version.tgz"
            if ($manifest.name -cne $name -or $manifest.version -cne $version -or $manifest.dist.tarball -cne $url) {
                throw "Unexpected npm metadata for $name@$version."
            }
            $archive = Join-Path $stage 'package.tgz'
            Invoke-WebRequest -UseBasicParsing -Uri $url -MaximumRedirection 0 -TimeoutSec 240 -OutFile $archive
            $stream = [IO.File]::OpenRead($archive)
            $sha = [Security.Cryptography.SHA512]::Create()
            try {
                $digest = [Convert]::ToBase64String($sha.ComputeHash($stream))
            } finally {
                $stream.Dispose()
                $sha.Dispose()
            }
            if ("sha512-$digest" -cne $manifest.dist.integrity) { throw "SHA-512 verification failed for $name." }

            [void][IO.Directory]::CreateDirectory($destination)
            & $tar -xzf $archive -C $destination --strip-components 1 $member
            if ($LASTEXITCODE -ne 0) { throw "Could not extract $name." }
        }

        function Publish-File($name, $directory) {
            $next = Join-Path $stage $name
            $destination = Join-Path $directory $name
            if ([IO.File]::Exists($destination)) {
                [IO.File]::Replace($next, $destination, "$next.old")
            } else {
                [IO.File]::Move($next, $destination)
            }
        }

        function Install-Release {
            $release = Join-Path $root $version
            $prefix = $release
            if (![IO.Directory]::Exists($release)) {
                [Console]::Error.WriteLine("Installing Sprocket $version for Windows x64...")
                $url = "$registry/$($native.Replace('/', '%2f'))/$version"
                $package = Invoke-RestMethod -UseBasicParsing -Uri $url -MaximumRedirection 0 -TimeoutSec 20
                $prefix = Join-Path $stage 'release'
                Expand-Package $package $native $prefix 'package/bin/sprocket.exe'
                Expand-Package $app 'usesprocket' (Join-Path $prefix 'share/sprocket') 'package/web'
            }
            foreach ($file in 'bin/sprocket.exe', 'share/sprocket/web/index.html') {
                $path = Join-Path $prefix $file
                if (![IO.File]::Exists($path) -or [IO.FileInfo]::new($path).Length -eq 0) {
                    throw "Missing or empty file: $path"
                }
            }
            if ($prefix -ne $release) { [IO.Directory]::Move($prefix, $release) }

            if ($action -eq 'setup') { Install-Launcher }
            [IO.File]::WriteAllText((Join-Path $stage 'current'), $version)
            Publish-File 'current' $root
        }

        $pointer = Join-Path $root 'current'
        $current = $env:SPROCKET_WINDOWS_VERSION
        $tls = [Net.ServicePointManager]::SecurityProtocol
        $lock = $null
        $stage = $null
        try {
            [Net.ServicePointManager]::SecurityProtocol = $tls -bor [Net.SecurityProtocolType]::Tls12
            if ($action -ne 'check') {
                $lock = [IO.File]::Open((Join-Path $root 'update.lock'), 'OpenOrCreate', 'Write', 'None')
            }
            $app = Invoke-RestMethod -UseBasicParsing -Uri "$registry/usesprocket/latest" -MaximumRedirection 0 -TimeoutSec 20
            $version = $app.version
            if ($version -isnot [string] -or $version -notmatch '\A[0-9]+\.[0-9]+\.[0-9]+\z' -or
                ([version]$version).ToString() -ne $version) {
                throw 'Invalid stable version from npm.'
            }
            if ($action -ne 'setup' -and [version]$version -le [version]$current) {
                $status = 'idle'
            } elseif ($action -eq 'check') {
                $status = 'available'
            } else {
                if ([IO.File]::Exists($pointer) -and [version][IO.File]::ReadAllText($pointer) -gt [version]$version) {
                    throw 'A newer version of Sprocket is already installed.'
                }
                $stage = Join-Path $root ([IO.Path]::GetRandomFileName())
                [void][IO.Directory]::CreateDirectory($stage)
                Install-Release
                $status = 'installed'
            }
        } finally {
            [Net.ServicePointManager]::SecurityProtocol = $tls
            if ($lock) { $lock.Dispose() }
            if ($stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
        }

        if ($action -eq 'setup') { return }
        if ($env:SPROCKET_UPDATE_MANAGED -eq '1') {
            @{status=$status; currentVersion=$current; version=$version; restartLauncher='sprocket'} | ConvertTo-Json -Compress
        } elseif ($status -eq 'idle') {
            "Sprocket $current is up to date."
        } elseif ($status -eq 'available') {
            "Sprocket $version is available. Run sprocket update to install it."
        } else {
            "Updated Sprocket to $version. Restart Sprocket to use it."
        }
    }

    function Install-Launcher {
        # A console exe forwards arguments and standard handles without a second shell parse.
        $launcher = @'
using System;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;

class Sprocket {
    static int Run(string program, string arguments) {
        var start = new ProcessStartInfo(program, arguments) { UseShellExecute = false };
        using (var child = Process.Start(start)) {
            child.WaitForExit();
            return child.ExitCode;
        }
    }

    static int Update(string script, string action) {
        var shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        return Run(shell, "-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File \"" + script + "\" " + action);
    }

    static int Main(string[] args) {
        var bin = AppDomain.CurrentDomain.BaseDirectory;
        var root = Path.GetFullPath(Path.Combine(bin, ".."));
        var script = Path.Combine(root, "update.ps1");
        var restart = Path.Combine(root, Path.GetRandomFileName());
        try {
            // A running server may be older than the active release. Keep its version for checks.
            if (args.Length == 2 && args[0] == script && (args[1] == "check" || args[1] == "install") &&
                Environment.GetEnvironmentVariable("SPROCKET_UPDATE_MANAGED") == "1") {
                return Update(script, args[1]);
            }
            Environment.SetEnvironmentVariable("SPROCKET_UPDATE_MANAGED", null);
            Environment.SetEnvironmentVariable("SPROCKET_UPDATE_NODE", Path.Combine(bin, "sprocket.exe"));
            Environment.SetEnvironmentVariable("SPROCKET_UPDATE_SCRIPT", script);
            Environment.SetEnvironmentVariable("SPROCKET_RESTART_FILE", restart);
            Console.CancelKeyPress += (sender, e) => e.Cancel = true;
            for (;;) {
                var version = Version.Parse(File.ReadAllText(Path.Combine(root, "current"))).ToString();
                Environment.SetEnvironmentVariable("SPROCKET_WINDOWS_VERSION", version);
                if (args.Length > 0 && (args[0] == "update" || args[0] == "upgrade")) {
                    if (args.Length == 1) return Update(script, "install");
                    if (args.Length == 2 && args[1] == "--check") return Update(script, "check");
                }

                var exe = Path.Combine(root, version, "bin", "sprocket.exe");
                var code = Run(exe, Regex.Replace(Environment.CommandLine, @"^(?:""[^""]*""|\S+)\s*", ""));
                if (!File.Exists(restart) || File.ReadAllText(restart) != "sprocket") return code;
                File.Delete(restart);
                Environment.SetEnvironmentVariable("SPROCKET_RESTARTED", "1");
            }
        } catch (Exception e) {
            Console.Error.WriteLine("Sprocket: " + e.Message);
            return 1;
        }
    }
}
'@
        [IO.File]::WriteAllText((Join-Path $stage 'launcher.cs'), $launcher)
        Push-Location -LiteralPath $stage
        try {
            & "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe /out:sprocket.exe launcher.cs
            if ($LASTEXITCODE -ne 0) { throw 'Could not build the Sprocket launcher.' }
        } finally {
            Pop-Location
        }
        [IO.File]::WriteAllText((Join-Path $stage 'update.ps1'), $update.ToString())
        Publish-File 'update.ps1' $root
        Publish-File 'sprocket.exe' $bin
    }

    $root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'SprocketCLI'
    $bin = Join-Path $root 'bin'
    [void][IO.Directory]::CreateDirectory($bin)
    & $update setup $root

    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($bin -notin ($userPath -split ';')) {
        # SetEnvironmentVariable notifies Explorer, but expands references like %USERPROFILE%.
        $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
        try {
            $raw = $key.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
            [Environment]::SetEnvironmentVariable('Path', "$bin;$userPath".TrimEnd(';'), 'User')
            if ($raw -and $raw -cne $userPath) {
                $key.SetValue('Path', "$bin;$raw", 'ExpandString')
            }
        } finally {
            $key.Dispose()
        }
    }
    if ($bin -notin ($env:Path -split ';')) { $env:Path = "$bin;$env:Path" }
    "Installed $bin\sprocket.exe. Launch Sprocket with: sprocket"
}
