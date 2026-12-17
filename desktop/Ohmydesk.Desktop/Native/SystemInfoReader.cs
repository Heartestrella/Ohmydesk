namespace Ohmydesk.Desktop.Native;

public sealed record SystemInfo(
    bool Supported,
    double CpuPercent,
    double MemPercent,
    ulong MemUsed,
    ulong MemTotal,
    double DiskPercent,
    ulong DiskFree,
    ulong DiskTotal,
    ulong UptimeSeconds,
    string CapturedAt);

/// <summary>
/// 直接读 Win32 性能计数器，不依赖 PowerShell / WMI / 外部进程。
/// CPU 第一次采样没有历史值，会短暂等待后补一次。
/// </summary>
public static class SystemInfoReader
{
    private static readonly object CpuLock = new();
    private static ulong _lastIdle;
    private static ulong _lastBusy;
    private static DateTime _lastAt = DateTime.MinValue;

    public static SystemInfo Read()
    {
        var cpu = ReadCpuPercent();
        if (cpu < 0)
        {
            Thread.Sleep(120);
            cpu = ReadCpuPercent();
        }
        if (cpu < 0) cpu = 0;

        var mem = new Win32.MEMORYSTATUSEX { dwLength = (uint)System.Runtime.InteropServices.Marshal.SizeOf<Win32.MEMORYSTATUSEX>() };
        ulong memTotal = 0, memUsed = 0;
        double memPercent = 0;
        if (Win32.GlobalMemoryStatusEx(ref mem))
        {
            memTotal = mem.ullTotalPhys;
            memUsed = mem.ullTotalPhys > mem.ullAvailPhys ? mem.ullTotalPhys - mem.ullAvailPhys : 0;
            memPercent = mem.dwMemoryLoad;
        }

        ulong diskFree = 0, diskTotal = 0;
        double diskPercent = 0;
        var root = Environment.GetEnvironmentVariable("SystemDrive");
        if (string.IsNullOrWhiteSpace(root)) root = "C:";
        if (Win32.GetDiskFreeSpaceExW(root + "\\", out var free, out var total, out _) && total > 0)
        {
            diskFree = free;
            diskTotal = total;
            diskPercent = (double)(total - free) / total * 100;
        }

        var uptime = Win32.GetTickCount64() / 1000;

        return new SystemInfo(
            true,
            Math.Round(cpu, 1),
            memPercent,
            memUsed,
            memTotal,
            Math.Round(diskPercent, 1),
            diskFree,
            diskTotal,
            uptime,
            DateTimeOffset.Now.ToString("O"));
    }

    private static double ReadCpuPercent()
    {
        if (!Win32.GetSystemTimes(out var idle, out var kernel, out var user))
            return -1;

        var idleValue = FileTime(idle);
        var busyValue = FileTime(kernel) + FileTime(user);

        lock (CpuLock)
        {
            var now = DateTime.UtcNow;
            if (_lastAt == DateTime.MinValue || now - _lastAt < TimeSpan.FromMilliseconds(120))
            {
                _lastIdle = idleValue;
                _lastBusy = busyValue;
                _lastAt = now;
                return -1;
            }

            var idleDelta = idleValue - _lastIdle;
            var busyDelta = busyValue - _lastBusy;
            _lastIdle = idleValue;
            _lastBusy = busyValue;
            _lastAt = now;

            if (busyDelta == 0 || idleDelta > busyDelta) return 0;
            return (double)(busyDelta - idleDelta) / busyDelta * 100;
        }
    }

    private static ulong FileTime(Win32.FILETIME value) =>
        ((ulong)value.HighDateTime << 32) | value.LowDateTime;
}
