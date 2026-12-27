# Builds android/build/mobdeck.apk without Gradle, using the Android build-tools directly.
# Needs: JDK 17 (winget install Microsoft.OpenJDK.17) and an Android SDK with
# build-tools/34.0.0 + platforms/android-34 (default location: %LOCALAPPDATA%\MobDeckAndroidSdk).
param(
    [string]$Sdk = "$env:LOCALAPPDATA\MobDeckAndroidSdk",
    [switch]$Install
)
$ErrorActionPreference = 'Stop'

$root  = Split-Path -Parent $PSScriptRoot
$app   = Join-Path $root 'android'
$out   = Join-Path $app 'build'
$bt    = Join-Path $Sdk 'build-tools\34.0.0'
$jar   = Join-Path $Sdk 'platforms\android-34\android.jar'
$jdk   = Get-ChildItem 'C:\Program Files\Microsoft' -Directory -Filter 'jdk-17*' | Select-Object -First 1 -ExpandProperty FullName
if (-not $jdk) { throw 'JDK 17 not found. Install with: winget install Microsoft.OpenJDK.17' }
if (-not (Test-Path $jar)) { throw "Android platform not found at $jar" }
$env:JAVA_HOME = $jdk
$env:Path = "$jdk\bin;$env:Path"

function Invoke-Tool([string]$exe, [string[]]$argList) {
    & $exe @argList
    if ($LASTEXITCODE -ne 0) { throw "$([IO.Path]::GetFileName($exe)) failed (exit $LASTEXITCODE)" }
}

if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force "$out\res\mipmap-xxxhdpi", "$out\classes", "$out\dex" | Out-Null

# Launcher icon: reuse the web app icon.
Copy-Item (Join-Path $root 'public\icons\icon-192.png') "$out\res\mipmap-xxxhdpi\ic_launcher.png"

Write-Host '1/6 Compiling resources'
Invoke-Tool "$bt\aapt2.exe" @('compile', '--dir', "$out\res", '-o', "$out\res.zip")
Write-Host '2/6 Linking manifest'
Invoke-Tool "$bt\aapt2.exe" @('link', '-I', $jar, '--manifest', "$app\AndroidManifest.xml", '-o', "$out\unsigned.apk", "$out\res.zip")

Write-Host '3/6 Compiling Java'
$sources = Get-ChildItem "$app\src" -Recurse -Filter *.java | ForEach-Object FullName
Invoke-Tool "$jdk\bin\javac.exe" (@('-encoding', 'UTF-8', '-source', '1.8', '-target', '1.8', '-Xlint:-options', '-bootclasspath', $jar, '-d', "$out\classes") + $sources)

Write-Host '4/6 Converting to dex'
$classes = Get-ChildItem "$out\classes" -Recurse -Filter *.class | ForEach-Object FullName
Invoke-Tool "$bt\d8.bat" (@('--release', '--min-api', '24', '--lib', $jar, '--output', "$out\dex") + $classes)

Write-Host '5/6 Packaging'
Push-Location "$out\dex"
try { Invoke-Tool "$bt\aapt.exe" @('add', "$out\unsigned.apk", 'classes.dex') } finally { Pop-Location }
Invoke-Tool "$bt\zipalign.exe" @('-f', '-p', '4', "$out\unsigned.apk", "$out\aligned.apk")

Write-Host '6/6 Signing'
$ks = Join-Path $app 'mobdeck.keystore'
if (-not (Test-Path $ks)) {
    Invoke-Tool "$jdk\bin\keytool.exe" @('-genkeypair', '-keystore', $ks, '-alias', 'mobdeck', '-keyalg', 'RSA',
        '-keysize', '2048', '-validity', '10000', '-storepass', 'mobdeck', '-keypass', 'mobdeck',
        '-dname', 'CN=MobDeck')
}
$apk = Join-Path $out 'mobdeck.apk'
Invoke-Tool "$bt\apksigner.bat" @('sign', '--ks', $ks, '--ks-pass', 'pass:mobdeck', '--key-pass', 'pass:mobdeck',
    '--out', $apk, "$out\aligned.apk")
Write-Host "Built $apk ($([math]::Round((Get-Item $apk).Length / 1KB)) KB)" -ForegroundColor Green
# Version of this APK, read by the PC server to offer over-the-air updates to phones.
[xml]$manifest = Get-Content (Join-Path $PSScriptRoot "../android/AndroidManifest.xml") -Raw
$ns = "http://schemas.android.com/apk/res/android"
@{ code = [int]$manifest.manifest.GetAttribute("versionCode", $ns); name = $manifest.manifest.GetAttribute("versionName", $ns) } |
    ConvertTo-Json -Compress | Set-Content (Join-Path $out "version.json") -Encoding ascii

if ($Install) {
    $adb = Get-ChildItem "$env:LOCALAPPDATA\Microsoft\WinGet\Packages" -Recurse -Filter adb.exe -ErrorAction SilentlyContinue |
        Select-Object -First 1 -ExpandProperty FullName
    if (-not $adb) { $adb = 'adb' }
    Invoke-Tool $adb @('install', '-r', $apk)
}
