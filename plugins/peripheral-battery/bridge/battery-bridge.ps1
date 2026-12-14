#requires -Version 5.1
<#
  外设电量桥接服务（Ohmydesk 插件 bridge）

  只做一件事：把本机外设电量整理成 JSON，供插件通过
  http://127.0.0.1:<port>/api/devices 读取。

  - 只监听 127.0.0.1，不接受外部连接
  - 不写文件、不上传、不读用户文档
  - 数据来源：Windows 蓝牙 LE GATT Battery Service（0x180F/0x2A19）、
    以及 GetSystemPowerStatus 的本机电量

  用法：
    powershell -NoProfile -ExecutionPolicy Bypass -File battery-bridge.ps1
    powershell ... -File battery-bridge.ps1 -Port 17891
    powershell ... -File battery-bridge.ps1 -Mock      # 假数据，用于调试 UI
    powershell ... -File battery-bridge.ps1 -Once      # 打印一次 JSON 后退出
#>
param(
  [int]$Port = 17890,
  [switch]$Mock,
  [switch]$Once
)

$ErrorActionPreference = 'Stop'
$script:Version = '0.1.0'
$script:StartedAt = Get-Date

# ---------------------------------------------------------------- 通用

function Write-Json($obj) {
  $obj | ConvertTo-Json -Depth 6 -Compress
}

function Get-EpochSeconds {
  [int][DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
}

# ---------------------------------------------------------------- 本机电量

if (-not ('PowerProbe' -as [type])) {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class PowerProbe
{
    [StructLayout(LayoutKind.Sequential)]
    public struct SYSTEM_POWER_STATUS
    {
        public byte ACLineStatus;
        public byte BatteryFlag;
        public byte BatteryLifePercent;
        public byte SystemStatusFlag;
        public uint BatteryLifeTime;
        public uint BatteryFullLifeTime;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetSystemPowerStatus(out SYSTEM_POWER_STATUS status);
}
'@
}

function Get-SystemBattery {
  $status = New-Object PowerProbe+SYSTEM_POWER_STATUS
  if (-not [PowerProbe]::GetSystemPowerStatus([ref]$status)) { return $null }
  if ($status.BatteryLifePercent -eq 255) { return $null }
  return [pscustomobject]@{
    id         = 'system:battery'
    name       = '本机电池'
    kind       = 'system'
    connected  = $true
    charging   = ($status.ACLineStatus -eq 1)
    battery    = [int]$status.BatteryLifePercent
    source     = 'GetSystemPowerStatus'
  }
}

# ---------------------------------------------------------------- 蓝牙 LE 电量

$script:WinRtReady = $false
$script:AwaitGeneric = $null

function Initialize-WinRt {
  if ($script:WinRtReady) { return $true }
  try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
    [Windows.Devices.Bluetooth.BluetoothLEDevice, Windows.Devices.Bluetooth, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Enumeration.DeviceInformation, Windows.Devices.Enumeration, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.GenericAttributeProfile.GattDeviceService, Windows.Devices.Bluetooth, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristic, Windows.Devices.Bluetooth, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.BluetoothCacheMode, Windows.Devices.Bluetooth, ContentType = WindowsRuntime] | Out-Null
    [Windows.Devices.Bluetooth.BluetoothConnectionStatus, Windows.Devices.Bluetooth, ContentType = WindowsRuntime] | Out-Null
    [Windows.Storage.Streams.DataReader, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null

    $script:AwaitGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
      })[0]
    if (-not $script:AwaitGeneric) { throw 'AsTask 投影不可用' }
    $script:WinRtReady = $true
    return $true
  } catch {
    return $false
  }
}

function Await-Op($operation, [Type]$type) {
  $method = $script:AwaitGeneric.MakeGenericMethod($type)
  $task = $method.Invoke($null, @($operation))
  $task.Wait(-1) | Out-Null
  return $task.Result
}

$BatteryService = [guid]'0000180f-0000-1000-8000-00805f9b34fb'
$BatteryLevelChar = [guid]'00002a19-0000-1000-8000-00805f9b34fb'

function Read-BleBattery($device) {
  if ($device.ConnectionStatus -ne [Windows.Devices.Bluetooth.BluetoothConnectionStatus]::Connected) {
    return $null
  }
  try {
    $services = Await-Op ($device.GetGattServicesAsync([Windows.Devices.Bluetooth.BluetoothCacheMode]::Uncached)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattDeviceServicesResult])
    if (-not $services -or $services.Status.ToString() -ne 'Success') { return $null }
    foreach ($service in $services.Services) {
      if ($service.Uuid -ne $BatteryService) { continue }
      $chars = Await-Op ($service.GetCharacteristicsAsync([Windows.Devices.Bluetooth.BluetoothCacheMode]::Uncached)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattCharacteristicsResult])
      if (-not $chars -or $chars.Status.ToString() -ne 'Success') { return $null }
      foreach ($chr in $chars.Characteristics) {
        if ($chr.Uuid -ne $BatteryLevelChar) { continue }
        $read = Await-Op ($chr.ReadValueAsync([Windows.Devices.Bluetooth.BluetoothCacheMode]::Uncached)) ([Windows.Devices.Bluetooth.GenericAttributeProfile.GattReadResult])
        if (-not $read -or $read.Status.ToString() -ne 'Success' -or -not $read.Value) { return $null }
        $bytes = [System.Runtime.InteropServices.WindowsRuntime.WindowsRuntimeBufferExtensions]::ToArray($read.Value)
        if ($bytes -and $bytes.Length -ge 1) { return [int]$bytes[0] }
      }
    }
  } catch {
    return $null
  }
  return $null
}

function Get-BleDevices {
  if (-not (Initialize-WinRt)) {
    return @()
  }
  $selector = [Windows.Devices.Bluetooth.BluetoothLEDevice]::GetDeviceSelector()
  $infos = Await-Op ([Windows.Devices.Enumeration.DeviceInformation]::FindAllAsync($selector)) ([Windows.Devices.Enumeration.DeviceInformationCollection])
  $list = @()
  foreach ($info in $infos) {
    $name = $info.Name
    if ([string]::IsNullOrWhiteSpace($name)) { $name = '蓝牙设备' }
    $entry = [pscustomobject]@{
      id        = "ble:$($info.Id)"
      name      = $name
      kind      = 'ble'
      connected = $false
      charging  = $false
      battery   = $null
      source    = 'gatt:0x2A19'
    }
    try {
      $device = Await-Op ([Windows.Devices.Bluetooth.BluetoothLEDevice]::FromIdAsync($info.Id)) ([Windows.Devices.Bluetooth.BluetoothLEDevice])
      if ($device) {
        $entry.connected = ($device.ConnectionStatus -eq [Windows.Devices.Bluetooth.BluetoothConnectionStatus]::Connected)
        if ($entry.connected) {
          $level = Read-BleBattery $device
          if ($null -ne $level) { $entry.battery = $level }
        }
      }
    } catch {
      # 单个设备失败不影响其他设备。
    }
    $list += $entry
  }
  return $list
}

# ---------------------------------------------------------------- 汇总 + 缓存

$script:Cache = $null
$script:CacheAt = 0
$script:CacheTtlMs = 8000

function Get-MockDevices {
  return @(
    [pscustomobject]@{ id = 'ble:mock-controller'; name = 'Xbox Wireless Controller'; kind = 'ble'; connected = $true; charging = $false; battery = 62; source = 'mock' },
    [pscustomobject]@{ id = 'ble:mock-mouse'; name = 'MX Master 3S'; kind = 'ble'; connected = $true; charging = $false; battery = 12; source = 'mock' },
    [pscustomobject]@{ id = 'ble:mock-headset'; name = 'WH-1000XM5'; kind = 'ble'; connected = $true; charging = $true; battery = 88; source = 'mock' },
    [pscustomobject]@{ id = 'ble:mock-keyboard'; name = 'Keychron K3'; kind = 'ble'; connected = $false; charging = $false; battery = $null; source = 'mock' }
  )
}

function Get-Snapshot {
  if ($Mock) {
    return [pscustomobject]@{
      ok        = $true
      version   = $script:Version
      mock      = $true
      updatedAt = (Get-EpochSeconds)
      elapsedMs = 1
      devices   = @(Get-MockDevices)
    }
  }

  $now = [DateTime]::UtcNow
  if ($script:Cache -and ($now - $script:CacheAt).TotalMilliseconds -lt $script:CacheTtlMs) {
    return $script:Cache
  }

  $sw = [System.Diagnostics.Stopwatch]::StartNew()
  $devices = @()
  $system = Get-SystemBattery
  if ($system) { $devices += $system }
  try {
    $devices += @(Get-BleDevices)
  } catch {
    # 蓝牙栈不可用时只返回本机电量。
  }
  $sw.Stop()

  $snapshot = [pscustomobject]@{
    ok        = $true
    version   = $script:Version
    mock      = $false
    updatedAt = (Get-EpochSeconds)
    elapsedMs = [int]$sw.ElapsedMilliseconds
    devices   = @($devices)
  }
  $script:Cache = $snapshot
  $script:CacheAt = $now
  return $snapshot
}

# ---------------------------------------------------------------- HTTP

function Send-Response($stream, [int]$status, [string]$body, [string]$contentType = 'application/json; charset=utf-8') {
  $reason = switch ($status) {
    200 { 'OK' }
    204 { 'No Content' }
    404 { 'Not Found' }
    500 { 'Internal Server Error' }
    default { 'OK' }
  }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($body)
  $head = @(
    "HTTP/1.1 $status $reason",
    "Content-Type: $contentType",
    "Content-Length: $($bytes.Length)",
    'Access-Control-Allow-Origin: *',
    'Access-Control-Allow-Methods: GET, OPTIONS',
    'Access-Control-Allow-Headers: *',
    'Cache-Control: no-store',
    "X-Bridge: ohmydesk-peripheral-battery/$script:Version",
    'Connection: close',
    '',
    ''
  ) -join "`r`n"
  $headBytes = [System.Text.Encoding]::ASCII.GetBytes($head)
  $stream.Write($headBytes, 0, $headBytes.Length)
  if ($bytes.Length -gt 0) { $stream.Write($bytes, 0, $bytes.Length) }
  $stream.Flush()
}

function Read-RequestLine($stream) {
  $buffer = New-Object System.IO.MemoryStream
  $one = New-Object byte[] 1
  $seen = 0
  while ($stream.Read($one, 0, 1) -eq 1) {
    if ($one[0] -eq 10) {
      if ($seen -gt 0 -and $buffer.GetBuffer()[0] -eq 13) { break }
      break
    }
    $buffer.WriteByte($one[0])
    $seen++
    if ($seen -gt 8192) { break }
  }
  return [System.Text.Encoding]::ASCII.GetString($buffer.ToArray()).Trim()
}

function Start-Bridge {
  $listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $Port)
  $listener.Start()
  Write-Host "Ohmydesk 外设电量桥接已启动：http://127.0.0.1:$Port/api/devices"
  if ($Mock) { Write-Host '当前为 Mock 数据模式' }
  Write-Host '按 Ctrl+C 停止。'

  while ($true) {
    $client = $listener.AcceptTcpClient()
    try {
      $client.ReceiveTimeout = 5000
      $client.SendTimeout = 5000
      $stream = $client.GetStream()
      $line = Read-RequestLine $stream
      if ([string]::IsNullOrWhiteSpace($line)) { continue }
      $parts = $line -split ' '
      $method = $parts[0]
      $path = $parts[1]

      # 读掉剩余请求头，避免客户端收到 RST。
      try {
        $buffer = New-Object byte[] 1024
        while ($stream.DataAvailable) { [void]$stream.Read($buffer, 0, $buffer.Length) }
      } catch { }

      if ($method -eq 'OPTIONS') {
        Send-Response $stream 204 ''
        continue
      }
      if ($method -ne 'GET') {
        Send-Response $stream 404 (Write-Json @{ ok = $false; error = 'only GET' })
        continue
      }

      switch -Regex ($path) {
        '^/health' {
          Send-Response $stream 200 (Write-Json ([pscustomobject]@{
                ok = $true; version = $script:Version; mock = [bool]$Mock
                uptimeSec = [int]((Get-Date) - $script:StartedAt).TotalSeconds
              }))
        }
        '^/api/devices' {
          Send-Response $stream 200 (Write-Json (Get-Snapshot))
        }
        default {
          Send-Response $stream 404 (Write-Json @{ ok = $false; error = 'not found' })
        }
      }
    } catch {
      try { Send-Response $client.GetStream() 500 (Write-Json @{ ok = $false; error = "$($_.Exception.Message)" }) } catch { }
    } finally {
      try { $client.Close() } catch { }
    }
  }
}

# ---------------------------------------------------------------- 入口

if ($Once) {
  Write-Json (Get-Snapshot)
  exit 0
}

try {
  Start-Bridge
} catch {
  Write-Error "桥接启动失败：$($_.Exception.Message)"
  exit 1
}