$ErrorActionPreference = "Stop"
$root = Resolve-Path (Join-Path $PSScriptRoot "..")
$project = Join-Path $root "desktop\Ohmydesk.Desktop\Ohmydesk.Desktop.csproj"

dotnet run --project $project -c Debug
