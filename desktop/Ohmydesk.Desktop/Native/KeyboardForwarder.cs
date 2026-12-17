using System.Runtime.InteropServices;
using System.Text;

namespace Ohmydesk.Desktop.Native;

/// <summary>
/// 桌面宿主是 Progman 的子窗口（WS_EX_NOACTIVATE），永远拿不到原生键盘焦点。
/// 页面里的输入框虽然在 DOM 里有焦点，但 Windows 的按键只会送到前台窗口，
/// 所以这里用 WH_KEYBOARD_LL 临时接管按键，再翻译成 CDP Input.dispatchKeyEvent
/// 注入给 WebView。只在页面明确报告“正在编辑文本”时启用，并且每次按键都会
/// 校验前台窗口没有变，用户点去任务栏/别的程序就自动失效，不会吞掉全局键盘。
/// </summary>
internal sealed class KeyboardForwarder : IDisposable
{
    private const int WH_KEYBOARD_LL = 13;
    private const int WH_MOUSE_LL = 14;
    private const int WM_KEYDOWN = 0x0100;
    private const int WM_KEYUP = 0x0101;
    private const int WM_SYSKEYDOWN = 0x0104;
    private const int WM_SYSKEYUP = 0x0105;
    private const int WM_LBUTTONDOWN = 0x0201;
    private const int WM_RBUTTONDOWN = 0x0204;

    private const int VK_SHIFT = 0x10;
    private const int VK_CONTROL = 0x11;
    private const int VK_MENU = 0x12;
    private const int VK_CAPITAL = 0x14;
    private const int VK_LWIN = 0x5B;
    private const int VK_RWIN = 0x5C;
    private const int VK_TAB = 0x09;
    private const int VK_F4 = 0x73;
    private const int VK_ESCAPE = 0x1B;
    private const int VK_PROCESSKEY = 0xE5;

    private readonly LowLevelKeyboardProc _proc;
    private readonly LowLevelMouseProc _mouseProc;
    private readonly HashSet<uint> _pressed = new();
    private IntPtr _hook;
    private IntPtr _mouseHook;
    private IntPtr _foreground;
    private bool _active;
    private bool _disposed;
    private bool _shiftDown;
    private bool _ctrlDown;
    private bool _altDown;

    public event Action<KeyStroke>? Key;

    /// <summary>鼠标按下（屏幕物理像素），用于判断是否点到了 UI 外面。</summary>
    public event Action<int, int>? MouseDown;

    /// <summary>宿主主动放弃接管（前台变化 / 系统组合键 / Esc）时通知页面清焦点。</summary>
    public event Action? Deactivated;

    public KeyboardForwarder()
    {
        _proc = HookCallback;
        _mouseProc = MouseHookCallback;
    }

    public bool IsActive => _active;

    /// <summary>前台窗口是否仍是接管时那个（用户切走就应立刻释放）。</summary>
    public bool IsForegroundActive => _active && GetForegroundWindow() == _foreground;

    /// <summary>宿主侧主动释放（例如点到桌面空白），会通知页面清焦点。</summary>
    public void Release()
    {
        if (!_active) return;
        _active = false;
        _pressed.Clear();
        _shiftDown = _ctrlDown = _altDown = false;
        ReleaseMouseHook();
        Deactivated?.Invoke();
    }

    public void SetActive(bool active)
    {
        if (_disposed) return;

        if (active)
        {
            _foreground = GetForegroundWindow();
            _active = true;
            _pressed.Clear();
            _shiftDown = IsDown(VK_SHIFT);
            _ctrlDown = IsDown(VK_CONTROL);
            _altDown = IsDown(VK_MENU);
            EnsureHook();
            EnsureMouseHook();
        }
        else
        {
            _active = false;
            _pressed.Clear();
            _shiftDown = _ctrlDown = _altDown = false;
            ReleaseMouseHook();
        }
    }

    private void EnsureHook()
    {
        if (_hook != IntPtr.Zero) return;
        _hook = SetWindowsHookExKeyboard(WH_KEYBOARD_LL, _proc, GetModuleHandle(null), 0);
        if (_hook == IntPtr.Zero)
        {
            DesktopLog.Write($"keyboard hook install failed err={Marshal.GetLastWin32Error()}");
        }
        else
        {
            DesktopLog.Write("keyboard hook installed");
        }
    }

    private void EnsureMouseHook()
    {
        if (_mouseHook != IntPtr.Zero) return;
        _mouseHook = SetWindowsHookEx(WH_MOUSE_LL, _mouseProc, GetModuleHandle(null), 0);
        if (_mouseHook == IntPtr.Zero)
            DesktopLog.Write($"mouse hook install failed err={Marshal.GetLastWin32Error()}");
    }

    private void ReleaseMouseHook()
    {
        if (_mouseHook == IntPtr.Zero) return;
        UnhookWindowsHookEx(_mouseHook);
        _mouseHook = IntPtr.Zero;
    }

    private IntPtr MouseHookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode >= 0 && _active)
        {
            var msg = wParam.ToInt32();
            if (msg is WM_LBUTTONDOWN or WM_RBUTTONDOWN)
            {
                var data = Marshal.PtrToStructure<MSLLHOOKSTRUCT>(lParam);
                try { MouseDown?.Invoke(data.pt.X, data.pt.Y); }
                catch { /* 回调里不能抛 */ }
            }
        }
        return CallNextHookEx(_mouseHook, nCode, wParam, lParam);
    }

    private IntPtr HookCallback(int nCode, IntPtr wParam, IntPtr lParam)
    {
        if (nCode < 0 || !_active)
            return CallNextHookEx(_hook, nCode, wParam, lParam);

        // 前台窗口一旦变化，说明用户已经去点任务栏/别的程序了，立刻放手。
        if (GetForegroundWindow() != _foreground)
        {
            _active = false;
            _pressed.Clear();
            Deactivated?.Invoke();
            return CallNextHookEx(_hook, nCode, wParam, lParam);
        }

        var msg = wParam.ToInt32();
        var isDown = msg is WM_KEYDOWN or WM_SYSKEYDOWN;
        var isUp = msg is WM_KEYUP or WM_SYSKEYUP;
        if (!isDown && !isUp)
            return CallNextHookEx(_hook, nCode, wParam, lParam);

        var data = Marshal.PtrToStructure<KBDLLHOOKSTRUCT>(lParam);
        var vk = data.vkCode;

        // 输入法处理键、纯修饰键：不生成字符，也不该被页面当成普通按键。
        if (vk == VK_PROCESSKEY)
            return new IntPtr(1);

        // Win / CapsLock 交给系统处理，否则开始菜单和大小写切换都会失效。
        if (vk is VK_LWIN or VK_RWIN or VK_CAPITAL)
            return CallNextHookEx(_hook, nCode, wParam, lParam);

        if (vk is VK_SHIFT or VK_CONTROL or VK_MENU ||
            vk is 0xA0 or 0xA1 or 0xA2 or 0xA3 or 0xA4 or 0xA5)
        {
            // 修饰键本身不产生字符，放给系统更新全局键状态，Alt+Tab / Ctrl+Esc
            // 这类系统组合键才能正常工作；普通按键仍然由下面吞掉后注入页面。
            if (vk is VK_SHIFT or 0xA0 or 0xA1) _shiftDown = isDown;
            else if (vk is VK_CONTROL or 0xA2 or 0xA3) _ctrlDown = isDown;
            else if (vk is VK_MENU or 0xA4 or 0xA5) _altDown = isDown;
            if (isUp) _pressed.Remove(vk);
            return CallNextHookEx(_hook, nCode, wParam, lParam);
        }

        // Win 组合键、Alt+Tab、Alt+F4、Ctrl+Esc 留给系统，否则用户切不出去。
        if (IsSystemChord(vk))
        {
            _active = false;
            _pressed.Clear();
            Deactivated?.Invoke();
            return CallNextHookEx(_hook, nCode, wParam, lParam);
        }

        var shift = _shiftDown || IsDown(VK_SHIFT);
        var ctrl = _ctrlDown || IsDown(VK_CONTROL);
        var alt = _altDown || IsDown(VK_MENU);

        var stroke = BuildStroke(vk, data.scanCode, isDown, shift, ctrl, alt,
            isDown && _pressed.Contains(vk));
        if (isDown) _pressed.Add(vk); else _pressed.Remove(vk);

        if (stroke is not null)
        {
            try { Key?.Invoke(stroke); }
            catch (Exception ex) { DesktopLog.Write($"keyboard forward failed: {ex.Message}"); }
        }

        if (vk == VK_ESCAPE && isDown)
        {
            _active = false;
            _pressed.Clear();
            Deactivated?.Invoke();
        }

        // 全部吞掉，避免同一次按键又落到前台（Progman/任务栏搜索框）里。
        return new IntPtr(1);
    }

    private bool IsSystemChord(uint vk)
    {
        if (IsDown(VK_LWIN) || IsDown(VK_RWIN)) return true;
        if (_altDown && (vk == VK_TAB || vk == VK_F4)) return true;
        if (_ctrlDown && vk == VK_ESCAPE) return true;
        return false;
    }

    private KeyStroke? BuildStroke(uint vk, uint scan, bool isDown, bool shift, bool ctrl, bool alt, bool repeat)
    {
        var modifiers = 0;
        if (alt) modifiers |= 1;
        if (ctrl) modifiers |= 2;
        if (shift) modifiers |= 8;

        var (key, code) = KeyName(vk);
        var text = string.Empty;
        var printable = false;

        if (isDown && !ctrl && !alt && vk != VK_PROCESSKEY)
        {
            text = Translate(vk, scan, shift);
            if (text.Length > 0 && (text[0] >= ' ' || text == "\t" || text == "\r"))
                printable = true;
        }

        if (key.Length == 0)
        {
            // 未识别的 OEM 键：有字符就用字符作为 key，没有就放弃。
            if (text.Length == 0) return null;
            key = text;
            code = string.Empty;
        }

        // 可打印字符走 keyDown + text，Chromium 会同时触发 keydown/input；
        // 控制键走 rawKeyDown，让浏览器执行默认动作（退格、方向键、回车等）。
        var type = isDown ? (printable ? "keyDown" : "rawKeyDown") : "keyUp";
        return new KeyStroke(type, key, code, vk, scan, modifiers, printable ? text : string.Empty, repeat);
    }

    private static string Translate(uint vk, uint scan, bool shift)
    {
        var state = new byte[256];
        if (shift) state[VK_SHIFT] = 0x80;
        if (IsDown(VK_CONTROL)) state[VK_CONTROL] = 0x80;
        if (IsDown(VK_MENU)) state[VK_MENU] = 0x80;
        if ((GetAsyncKeyState(VK_CAPITAL) & 1) != 0) state[VK_CAPITAL] = 0x01;

        var builder = new StringBuilder(8);
        var layout = GetKeyboardLayout(0);
        var count = ToUnicodeEx(vk, scan, state, builder, builder.Capacity, 0x04, layout);
        if (count <= 0) return string.Empty;
        return builder.ToString(0, Math.Min(count, builder.Length));
    }

    private static (string Key, string Code) KeyName(uint vk)
    {
        if (vk >= 0x41 && vk <= 0x5A)
        {
            var ch = (char)('a' + (vk - 0x41));
            return (ch.ToString(), $"Key{char.ToUpperInvariant(ch)}");
        }

        if (vk >= 0x30 && vk <= 0x39)
            return (((char)vk).ToString(), $"Digit{(char)vk}");

        if (vk >= 0x60 && vk <= 0x69)
            return (((char)('0' + (vk - 0x60))).ToString(), $"Numpad{(char)('0' + (vk - 0x60))}");

        return vk switch
        {
            0x08 => ("Backspace", "Backspace"),
            0x09 => ("Tab", "Tab"),
            0x0D => ("Enter", "Enter"),
            0x1B => ("Escape", "Escape"),
            0x20 => (" ", "Space"),
            0x21 => ("PageUp", "PageUp"),
            0x22 => ("PageDown", "PageDown"),
            0x23 => ("End", "End"),
            0x24 => ("Home", "Home"),
            0x25 => ("ArrowLeft", "ArrowLeft"),
            0x26 => ("ArrowUp", "ArrowUp"),
            0x27 => ("ArrowRight", "ArrowRight"),
            0x28 => ("ArrowDown", "ArrowDown"),
            0x2D => ("Insert", "Insert"),
            0x2E => ("Delete", "Delete"),
            0x6A => ("*", "NumpadMultiply"),
            0x6B => ("+", "NumpadAdd"),
            0x6D => ("-", "NumpadSubtract"),
            0x6E => (".", "NumpadDecimal"),
            0x6F => ("/", "NumpadDivide"),
            0xBA => (";", "Semicolon"),
            0xBB => ("=", "Equal"),
            0xBC => (",", "Comma"),
            0xBD => ("-", "Minus"),
            0xBE => (".", "Period"),
            0xBF => ("/", "Slash"),
            0xC0 => ("`", "Backquote"),
            0xDB => ("[", "BracketLeft"),
            0xDC => ("\\", "Backslash"),
            0xDD => ("]", "BracketRight"),
            0xDE => ("'", "Quote"),
            >= 0x70 and <= 0x7B => ($"F{vk - 0x6F}", $"F{vk - 0x6F}"),
            _ => (string.Empty, string.Empty)
        };
    }

    // 宿主线程不是前台线程，GetKeyState 只反映本线程消息队列里最后处理过的
    // 按键状态，Ctrl/Shift 往往读不到；低级钩子必须用 GetAsyncKeyState 看全局。
    private static bool IsDown(int vk) => (GetAsyncKeyState(vk) & 0x8000) != 0;

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        _active = false;
        ReleaseMouseHook();
        if (_hook != IntPtr.Zero)
        {
            UnhookWindowsHookEx(_hook);
            _hook = IntPtr.Zero;
        }
    }

    private delegate IntPtr LowLevelKeyboardProc(int nCode, IntPtr wParam, IntPtr lParam);
    private delegate IntPtr LowLevelMouseProc(int nCode, IntPtr wParam, IntPtr lParam);

    [StructLayout(LayoutKind.Sequential)]
    private struct KBDLLHOOKSTRUCT
    {
        public uint vkCode;
        public uint scanCode;
        public uint flags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct MSLLHOOKSTRUCT
    {
        public POINT pt;
        public uint mouseData;
        public uint flags;
        public uint time;
        public UIntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct POINT
    {
        public int X;
        public int Y;
    }

    [DllImport("user32.dll", EntryPoint = "SetWindowsHookExW", SetLastError = true)]
    private static extern IntPtr SetWindowsHookExKeyboard(int idHook, LowLevelKeyboardProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", EntryPoint = "SetWindowsHookExW", SetLastError = true)]
    private static extern IntPtr SetWindowsHookEx(int idHook, LowLevelMouseProc lpfn, IntPtr hMod, uint dwThreadId);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UnhookWindowsHookEx(IntPtr hhk);

    [DllImport("user32.dll")]
    private static extern IntPtr CallNextHookEx(IntPtr hhk, int nCode, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern short GetAsyncKeyState(int nVirtKey);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int ToUnicodeEx(uint wVirtKey, uint wScanCode, byte[] lpKeyState,
        StringBuilder pwszBuff, int cchBuff, uint wFlags, IntPtr dwhkl);

    [DllImport("user32.dll")]
    private static extern IntPtr GetKeyboardLayout(uint idThread);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetModuleHandle(string? lpModuleName);
}

internal sealed record KeyStroke(
    string Type,
    string Key,
    string Code,
    uint VirtualKey,
    uint ScanCode,
    int Modifiers,
    string Text,
    bool AutoRepeat);
