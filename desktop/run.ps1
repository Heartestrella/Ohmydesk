$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$project = Join-Path $root "desktop\Mypage.Desktop\Mypage.Desktop.csproj"

dotnet run --project $project -c Debug
