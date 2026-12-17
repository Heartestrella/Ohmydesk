param(
    [string]$Version = ""
)

$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$project = Join-Path $repo "desktop\Ohmydesk.Desktop\Ohmydesk.Desktop.csproj"
$publish = Join-Path $repo "desktop\publish\win-x64"
$dist = Join-Path $repo "dist"

[xml]$csproj = Get-Content -LiteralPath $project
$projectVersion = ($csproj.Project.PropertyGroup | Where-Object { $_.Version } | Select-Object -First 1).Version
if ([string]::IsNullOrWhiteSpace($Version)) {
    $Version = $projectVersion
}
if ([string]::IsNullOrWhiteSpace($Version)) {
    throw "无法从 csproj 读取 Version"
}

$wix = Get-Command wix -ErrorAction SilentlyContinue
$wixPath = if ($wix) { $wix.Source } else { "" }
if (-not $wixPath) {
    $wixExe = Join-Path $env:USERPROFILE ".dotnet\tools\wix.exe"
    if (Test-Path -LiteralPath $wixExe) {
        $wixPath = $wixExe
    }
}
if (-not $wixPath) {
    throw "找不到 WiX。请先执行：dotnet tool install --global wix --version 5.0.2"
}

Write-Host "Publishing Ohmydesk $Version ..."
& (Join-Path $repo "desktop\build.ps1")
if ($LASTEXITCODE -ne 0) { throw "dotnet publish failed" }

if (-not (Test-Path -LiteralPath (Join-Path $publish "static\index.html"))) {
    throw "发布目录缺少 static\index.html：$publish"
}

New-Item -ItemType Directory -Path $dist -Force | Out-Null
$msi = Join-Path $dist "Ohmydesk-$Version-x64.msi"
Write-Host "Building MSI -> $msi"
& $wixPath build `
    (Join-Path $repo "desktop\installer\Ohmydesk.wxs") `
    -d "PublishDir=$publish" `
    -d "Version=$Version" `
    -o $msi
if ($LASTEXITCODE -ne 0) { throw "WiX build failed" }

$hash = (Get-FileHash -LiteralPath $msi -Algorithm SHA256).Hash.ToLowerInvariant()
$sum = Join-Path $dist "SHA256SUMS.txt"
"$hash  $([System.IO.Path]::GetFileName($msi))" | Set-Content -LiteralPath $sum -Encoding ASCII

Write-Host ""
Write-Host "Done: $msi"
Write-Host "SHA256: $hash"
