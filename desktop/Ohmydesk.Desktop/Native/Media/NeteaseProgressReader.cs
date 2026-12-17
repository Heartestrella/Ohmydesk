using System.Runtime.InteropServices;

namespace Ohmydesk.Desktop.Native.Media;

/// <summary>
/// 网易云音乐当前版本不会通过 SMTC 提供可用的时间轴：duration 常年为 0，
/// canSeek 也是 false。这里移植 nativeHost 的只读内存探测逻辑，读取
/// cloudmusic.dll 里的播放器位置/时长，再覆盖到 SMTC 快照上。
///
/// 只读、不注入、不修改目标进程；模式匹配失败时安静降级，不影响 SMTC 本身。
/// </summary>
internal sealed class NeteaseProgressReader : IDisposable
{
    private const uint ProcessQueryInformation = 0x0400;
    private const uint ProcessVmRead = 0x0010;
    private const uint MemCommit = 0x1000;
    private const uint PageGuard = 0x100;
    private const uint PageNoAccess = 0x01;
    private const int ChunkBytes = 1024 * 1024;
    private const int MaxScanBytes = 64 * 1024 * 1024;

    private const string AudioPlayerPattern =
        "48 8D 0D ? ? ? ? E8 ? ? ? ? 48 8D 0D ? ? ? ? E8 ? ? ? ? 90 48 8D 0D ? ? ? ? E8 ? ? ? ? " +
        "48 8D 05 ? ? ? ? 48 8D A5 ? ? ? ? 5F 5D C3 CC CC CC CC CC 48 89 4C 24 ? 55 57 48 81 EC " +
        "? ? ? ? 48 8D 6C 24 ? 48 8D 7C 24";

    private const string AudioSchedulePattern =
        "66 0F 2E 0D ? ? ? ? 7A ? 75 ? 66 0F 2E 15";

    private readonly object _gate = new();
    private readonly Thread _thread;
    private volatile bool _stopping;
    private Reader? _reader;
    private DateTime _lastAttachAttempt = DateTime.MinValue;
    private DateTime _lastProcessCheck = DateTime.MinValue;
    private double _position;
    private double _duration;
    private int _state;
    private DateTime _updatedUtc = DateTime.MinValue;

    public NeteaseProgressReader()
    {
        _thread = new Thread(Loop)
        {
            IsBackground = true,
            Name = "netease-progress"
        };
    }

    public void Start()
    {
        if (_thread.IsAlive) return;
        _thread.Start();
    }

    private void Loop()
    {
        while (!_stopping)
        {
            Thread.Sleep(250);
            if (_stopping) break;

            var reader = _reader;
            if (reader is null)
            {
                if (DateTime.UtcNow - _lastProcessCheck < TimeSpan.FromSeconds(2)) continue;
                _lastProcessCheck = DateTime.UtcNow;
                if (FindProcessId() == 0) continue;

                // 网易云更新后模式可能对不上；不要每 250ms 扫 64MB。
                if (DateTime.UtcNow - _lastAttachAttempt < TimeSpan.FromSeconds(5)) continue;
                _lastAttachAttempt = DateTime.UtcNow;

                try
                {
                    reader = Attach();
                    _reader = reader;
                }
                catch
                {
                    continue;
                }
            }

            try
            {
                var (position, duration, state) = reader.Read();
                lock (_gate)
                {
                    _position = position;
                    _duration = duration;
                    _state = state;
                    _updatedUtc = DateTime.UtcNow;
                }
            }
            catch
            {
                reader.Dispose();
                if (ReferenceEquals(_reader, reader)) _reader = null;
            }
        }
    }

    /// <summary>
    /// 只覆盖网易云会话的时间轴，元数据和 SMTC 控制能力仍由系统提供。
    /// 当前系统会话可能是浏览器/启动器，所以也要覆盖 sessions 里的网易云项。
    /// </summary>
    public void Apply(MediaStatusInfo? status)
    {
        if (status is null) return;

        var hasNeteaseSession = status.Sessions?.Any(s => IsNeteaseApp(s.App)) == true;
        if (!IsNeteaseApp(status.Source) && !hasNeteaseSession) return;

        double position;
        double duration;
        double ageSeconds;
        lock (_gate)
        {
            if (_updatedUtc == DateTime.MinValue ||
                DateTime.UtcNow - _updatedUtc > TimeSpan.FromMilliseconds(1500))
                return;
            position = _position;
            duration = _duration;
            ageSeconds = (DateTime.UtcNow - _updatedUtc).TotalSeconds;
        }

        if (double.IsNaN(duration) || double.IsInfinity(duration) || duration <= 0) return;
        if (double.IsNaN(position) || double.IsInfinity(position)) return;
        // 内存里的位置是采样瞬间的值，读取线程 250ms 一轮、页面 1s 一轮，
        // 直接搬运会让歌词整体落后最多一秒。按采样到现在的时间补上播放量，
        // 和 SMTC 那条 LastUpdatedTime 补偿保持一致。播放状态以 SMTC 为准
        // （内存里的 state 编码没有可靠依据，不作判断）；多会话时顶层不一定
        // 是网易云，所以也看网易云会话自己的状态。
        var playing = string.Equals(status.State, "Playing", StringComparison.OrdinalIgnoreCase) ||
            (status.Sessions?.Any(s => IsNeteaseApp(s.App) &&
                string.Equals(s.State, "Playing", StringComparison.OrdinalIgnoreCase)) == true);
        if (playing && ageSeconds > 0 && ageSeconds < 2) position += ageSeconds;
        position = Math.Clamp(position, 0, duration);

        if (IsNeteaseApp(status.Source))
        {
            status.Position = position;
            status.Duration = duration;
        }

        if (status.Sessions is null) return;
        foreach (var session in status.Sessions)
        {
            if (!IsNeteaseApp(session.App)) continue;
            session.Position = position;
            session.Duration = duration;
        }
    }

    private static bool IsNeteaseApp(string? app) =>
        !string.IsNullOrEmpty(app) &&
        app.Contains("cloudmusic", StringComparison.OrdinalIgnoreCase);

    private static Reader Attach()
    {
        var pid = FindProcessId();
        if (pid == 0) throw new InvalidOperationException("cloudmusic.exe not running");

        var (moduleBase, moduleSize) = FindModule(pid);
        var handle = Win32.OpenProcess(ProcessQueryInformation | ProcessVmRead, false, (int)pid);
        if (handle == IntPtr.Zero)
            throw new InvalidOperationException("OpenProcess cloudmusic failed");

        var result = new Reader(handle, pid);
        var success = false;
        try
        {
            var player = ScanPattern(handle, moduleBase, moduleSize, AudioPlayerPattern);
            if (player.Count != 1)
                throw new InvalidOperationException($"AudioPlayer pattern matches={player.Count}");

            var schedule = ScanPattern(handle, moduleBase, moduleSize, AudioSchedulePattern);
            if (schedule.Count != 1)
                throw new InvalidOperationException($"Schedule pattern matches={schedule.Count}");

            result.Player = ResolveRip(handle, player[0], 3);
            result.Schedule = ResolveRip(handle, schedule[0], 4);
            _ = result.Read();
            success = true;
            return result;
        }
        finally
        {
            if (!success) result.Dispose();
        }
    }

    private static uint FindProcessId()
    {
        var snapshot = CreateToolhelp32Snapshot(Th32csSnapProcess, 0);
        if (snapshot == InvalidHandleValue || snapshot == IntPtr.Zero) return 0;

        try
        {
            var entry = new ProcessEntry32 { Size = (uint)Marshal.SizeOf<ProcessEntry32>() };
            if (!Process32FirstW(snapshot, ref entry)) return 0;
            do
            {
                if (string.Equals(entry.ExeFile, "cloudmusic.exe", StringComparison.OrdinalIgnoreCase))
                    return entry.ProcessId;
                entry.Size = (uint)Marshal.SizeOf<ProcessEntry32>();
            } while (Process32NextW(snapshot, ref entry));
            return 0;
        }
        finally
        {
            Win32.CloseHandle(snapshot);
        }
    }

    private static (long Base, uint Size) FindModule(uint pid)
    {
        var snapshot = CreateToolhelp32Snapshot(Th32csSnapModule | Th32csSnapModule32, pid);
        if (snapshot == InvalidHandleValue || snapshot == IntPtr.Zero)
            throw new InvalidOperationException("module snapshot failed");

        try
        {
            var entry = new ModuleEntry32 { Size = (uint)Marshal.SizeOf<ModuleEntry32>() };
            if (!Module32FirstW(snapshot, ref entry))
                throw new InvalidOperationException("cloudmusic.dll not found");

            do
            {
                if (string.Equals(entry.ModuleName, "cloudmusic.dll", StringComparison.OrdinalIgnoreCase))
                    return (entry.ModBaseAddr.ToInt64(), entry.ModBaseSize);
                entry.Size = (uint)Marshal.SizeOf<ModuleEntry32>();
            } while (Module32NextW(snapshot, ref entry));

            throw new InvalidOperationException("cloudmusic.dll not found");
        }
        finally
        {
            Win32.CloseHandle(snapshot);
        }
    }

    private static List<long> ScanPattern(IntPtr handle, long moduleBase, uint moduleSize, string pattern)
    {
        var needle = ParsePattern(pattern);
        if (moduleBase == 0 || moduleSize == 0 || moduleSize > 512L * 1024 * 1024)
            throw new InvalidOperationException("invalid module range");

        var moduleEnd = moduleBase + moduleSize;
        var cursor = moduleBase;
        var scanned = 0;
        var matches = new List<long>(2);

        while (cursor < moduleEnd && matches.Count < 2 && scanned < MaxScanBytes)
        {
            if (VirtualQueryEx(handle, new IntPtr(cursor), out var info,
                    (UIntPtr)Marshal.SizeOf<MemoryBasicInformation>()) == UIntPtr.Zero)
                break;

            var regionBase = info.BaseAddress.ToInt64();
            var regionSize = info.RegionSize.ToInt64();
            var regionEnd = regionBase + regionSize;
            if (regionEnd <= cursor) break;

            var start = Math.Max(cursor, regionBase);
            var end = Math.Min(moduleEnd, regionEnd);

            if (info.State == MemCommit &&
                (info.Protect & PageGuard) == 0 &&
                (info.Protect & 0xFF) != PageNoAccess &&
                IsReadable(info.Protect))
            {
                ScanRange(handle, start, end, needle, matches, ref scanned);
            }

            cursor = regionEnd;
        }

        return matches;
    }

    private static void ScanRange(IntPtr handle, long start, long end, byte[] needle,
        List<long> matches, ref int scanned)
    {
        var overlap = needle.Length - 1;
        var cursor = start;
        byte[] carry = Array.Empty<byte>();

        while (cursor < end && matches.Count < 2 && scanned < MaxScanBytes)
        {
            var remaining = end - cursor;
            var chunkSize = (int)Math.Min(ChunkBytes, remaining);
            if (chunkSize <= 0) break;

            byte[] chunk;
            try
            {
                chunk = ReadBytes(handle, cursor, chunkSize);
            }
            catch
            {
                cursor += chunkSize;
                scanned += chunkSize;
                continue;
            }

            byte[] combined = chunk;
            var baseAddress = cursor;
            if (carry.Length > 0)
            {
                combined = new byte[carry.Length + chunk.Length];
                Buffer.BlockCopy(carry, 0, combined, 0, carry.Length);
                Buffer.BlockCopy(chunk, 0, combined, carry.Length, chunk.Length);
                baseAddress = cursor - carry.Length;
            }

            for (var index = 0; index + needle.Length <= combined.Length && matches.Count < 2; index++)
            {
                if (combined[index] != needle[0]) continue;
                var found = true;
                for (var offset = 1; offset < needle.Length; offset++)
                {
                    if (needle[offset] != 0xFF && combined[index + offset] != needle[offset])
                    {
                        found = false;
                        break;
                    }
                }
                if (found) matches.Add(baseAddress + index);
            }

            if (combined.Length > overlap)
            {
                carry = new byte[overlap];
                Buffer.BlockCopy(combined, combined.Length - overlap, carry, 0, overlap);
            }
            else
            {
                carry = combined;
            }

            cursor += chunkSize;
            scanned += chunkSize;
        }
    }

    private static byte[] ParsePattern(string pattern)
    {
        var parts = pattern.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length == 0) throw new InvalidOperationException("empty pattern");

        var result = new byte[parts.Length];
        for (var i = 0; i < parts.Length; i++)
        {
            if (parts[i] is "?" or "??")
            {
                result[i] = 0xFF;
                continue;
            }
            if (!byte.TryParse(parts[i], System.Globalization.NumberStyles.HexNumber,
                    System.Globalization.CultureInfo.InvariantCulture, out var value))
                throw new InvalidOperationException($"invalid pattern byte {parts[i]}");
            result[i] = value;
        }
        return result;
    }

    private static long ResolveRip(IntPtr handle, long match, int displacementOffset)
    {
        var textAddress = match + displacementOffset;
        var displacement = ReadInt32(handle, textAddress);
        return textAddress + 4 + displacement;
    }

    private static bool IsReadable(uint protect) => (protect & 0xFF) is 0x02 or 0x04 or 0x08 or 0x20 or 0x40 or 0x80;

    private static byte[] ReadBytes(IntPtr handle, long address, int size)
    {
        if (size <= 0 || size > 16 * 1024 * 1024)
            throw new ArgumentOutOfRangeException(nameof(size));

        var buffer = new byte[size];
        if (!Win32.ReadProcessMemory(handle, new IntPtr(address), buffer, (UIntPtr)size, out var read) ||
            read != (UIntPtr)size)
            throw new InvalidOperationException("ReadProcessMemory failed");
        return buffer;
    }

    private static int ReadInt32(IntPtr handle, long address)
    {
        var data = ReadBytes(handle, address, 4);
        return BitConverter.ToInt32(data, 0);
    }

    private static double ReadDouble(IntPtr handle, long address)
    {
        var data = ReadBytes(handle, address, 8);
        return BitConverter.ToDouble(data, 0);
    }

    public void Dispose()
    {
        _stopping = true;
        _reader?.Dispose();
        _reader = null;
    }

    private sealed class Reader : IDisposable
    {
        private readonly IntPtr _handle;
        private bool _disposed;

        public Reader(IntPtr handle, uint pid)
        {
            _handle = handle;
            Pid = pid;
        }

        public uint Pid { get; }
        public long Player { get; set; }
        public long Schedule { get; set; }

        public (double Position, double Duration, int State) Read()
        {
            if (_disposed || _handle == IntPtr.Zero)
                throw new ObjectDisposedException(nameof(Reader));

            var schedule = ReadDouble(_handle, Schedule);
            var duration = ReadDouble(_handle, Player + 0xa8);
            var state = ReadInt32(_handle, Player + 0x60);

            if (double.IsNaN(schedule) || double.IsInfinity(schedule) ||
                double.IsNaN(duration) || double.IsInfinity(duration) ||
                schedule < 0 || duration <= 0 || duration > 86400 || schedule > duration + 2)
                throw new InvalidOperationException("invalid NetEase timeline");

            return (schedule, duration, state);
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            if (_handle != IntPtr.Zero) Win32.CloseHandle(_handle);
        }
    }

    private const uint Th32csSnapProcess = 0x00000002;
    private const uint Th32csSnapModule = 0x00000008;
    private const uint Th32csSnapModule32 = 0x00000010;
    private static readonly IntPtr InvalidHandleValue = new(-1);

    [StructLayout(LayoutKind.Sequential)]
    private struct MemoryBasicInformation
    {
        public IntPtr BaseAddress;
        public IntPtr AllocationBase;
        public uint AllocationProtect;
        public ushort PartitionId;
        public IntPtr RegionSize;
        public uint State;
        public uint Protect;
        public uint Type;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry32
    {
        public uint Size;
        public uint Usage;
        public uint ProcessId;
        public IntPtr DefaultHeapId;
        public uint ModuleId;
        public uint Threads;
        public uint ParentProcessId;
        public int PriClassBase;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string ExeFile;
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ModuleEntry32
    {
        public uint Size;
        public uint ModuleId;
        public uint ProcessId;
        public uint GlobalCountUsage;
        public uint ProcessCountUsage;
        public IntPtr ModBaseAddr;
        public uint ModBaseSize;
        public IntPtr HModule;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string ModuleName;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string ExePath;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32FirstW(IntPtr snapshot, ref ProcessEntry32 entry);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32NextW(IntPtr snapshot, ref ProcessEntry32 entry);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Module32FirstW(IntPtr snapshot, ref ModuleEntry32 entry);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Module32NextW(IntPtr snapshot, ref ModuleEntry32 entry);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern UIntPtr VirtualQueryEx(
        IntPtr process,
        IntPtr address,
        out MemoryBasicInformation buffer,
        UIntPtr length);
}
