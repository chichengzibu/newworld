using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

internal static class NewWorldInputRunner
{
    private const int SM_CXSCREEN = 0;
    private const int SM_CYSCREEN = 1;
    private const int SM_CMONITORS = 80;
    private const uint INPUT_MOUSE = 0;
    private const uint INPUT_KEYBOARD = 1;
    private const uint MOUSEEVENTF_MOVE = 0x0001;
    private const uint MOUSEEVENTF_LEFTDOWN = 0x0002;
    private const uint MOUSEEVENTF_LEFTUP = 0x0004;
    private const uint MOUSEEVENTF_WHEEL = 0x0800;
    private const uint MOUSEEVENTF_ABSOLUTE = 0x8000;
    private const uint MOUSEEVENTF_VIRTUALDESK = 0x4000;
    private const uint KEYEVENTF_KEYUP = 0x0002;
    private const uint KEYEVENTF_UNICODE = 0x0004;
    private const uint MAPVK_VK_TO_VSC = 0;
    private const int MAX_STDIN_CHARS = 32768;
    private const int MAX_TYPE_CHARS = 400;
    private const int MAX_DELTA = 1200;
    private const int MIN_SCREEN_WIDTH = 320;
    private const int MIN_SCREEN_HEIGHT = 200;
    private const int DRAG_STEPS = 12;
    private const int GWL_STYLE = -16;
    // winuser.h: ES_PASSWORD = 0x0020 (the 0x0200 value is a common misremembering).
    private const int ES_PASSWORD = 0x0020;
    private const uint DESKTOP_READOBJECTS = 0x0001;
    private const int UOI_NAME = 2;

    // These are secure-desktop or credential-management surfaces. Computer Use
    // must never type into them, even if the user approves a generic action.
    private static readonly HashSet<string> SensitiveProcesses =
        new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "logonui",
            "winlogon",
            "credentialuibroker",
            "consent",
            "lockapp",
            "securityhealthsystray",
            "keepass",
            "keepassxc",
            "1password",
            "bitwarden",
            "taskmgr",
            "regedit",
            "mmc",
            "services",
            "eventvwr",
            "diskmgmt",
        };

    private static readonly Dictionary<string, ushort> NamedVirtualKeys =
        new Dictionary<string, ushort>(StringComparer.OrdinalIgnoreCase)
        {
            { "BACKSPACE", 0x08 },
            { "TAB", 0x09 },
            { "ENTER", 0x0D },
            { "RETURN", 0x0D },
            { "SHIFT", 0x10 },
            { "CTRL", 0x11 },
            { "CONTROL", 0x11 },
            { "ALT", 0x12 },
            { "PAUSE", 0x13 },
            { "CAPSLOCK", 0x14 },
            { "ESCAPE", 0x1B },
            { "ESC", 0x1B },
            { "SPACE", 0x20 },
            { "PAGEUP", 0x21 },
            { "PGUP", 0x21 },
            { "PAGEDOWN", 0x22 },
            { "PGDN", 0x22 },
            { "END", 0x23 },
            { "HOME", 0x24 },
            { "LEFT", 0x25 },
            { "UP", 0x26 },
            { "RIGHT", 0x27 },
            { "DOWN", 0x28 },
            { "INSERT", 0x2D },
            { "DELETE", 0x2E },
            { "DEL", 0x2E },
            { "F1", 0x70 },
            { "F2", 0x71 },
            { "F3", 0x72 },
            { "F4", 0x73 },
            { "F5", 0x74 },
            { "F6", 0x75 },
            { "F7", 0x76 },
            { "F8", 0x77 },
            { "F9", 0x78 },
            { "F10", 0x79 },
            { "F11", 0x7A },
            { "F12", 0x7B },
        };

    [StructLayout(LayoutKind.Sequential)]
    private struct MOUSEINPUT
    {
        public int dx;
        public int dy;
        public uint mouseData;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct KEYBDINPUT
    {
        public ushort wVk;
        public ushort wScan;
        public uint dwFlags;
        public uint time;
        public IntPtr dwExtraInfo;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct HARDWAREINPUT
    {
        public uint uMsg;
        public ushort wParamL;
        public ushort wParamH;
    }

    [StructLayout(LayoutKind.Explicit)]
    private struct INPUTUNION
    {
        [FieldOffset(0)]
        public MOUSEINPUT mi;
        [FieldOffset(0)]
        public KEYBDINPUT ki;
        [FieldOffset(0)]
        public HARDWAREINPUT hi;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct INPUT
    {
        public uint type;
        public INPUTUNION u;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct RECT
    {
        public int left;
        public int top;
        public int right;
        public int bottom;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct GUITHREADINFO
    {
        public int cbSize;
        public uint flags;
        public IntPtr hwndActive;
        public IntPtr hwndFocus;
        public IntPtr hwndCapture;
        public IntPtr hwndMenuOwner;
        public IntPtr hwndMenuToggle;
        public IntPtr hwndSize;
        public RECT rcCaret;
    }

    private sealed class TargetWindow
    {
        public long Handle;
        public uint ProcessId;
        public string ProcessName = "";
        public string Title = "";
        public int ScreenWidth;
        public int ScreenHeight;
        public int MonitorCount;
        public bool FocusPasswordField;
    }

    private sealed class ExecuteRequest
    {
        public string Action = "";
        public long Handle;
        public uint ProcessId;
        public int X = -1;
        public int Y = -1;
        public int ToX = -1;
        public int ToY = -1;
        public int DeltaY;
        public string Key = "";
        public string Text = "";
        public string TitleHash = "";
    }

    [DllImport("user32.dll")]
    private static extern int GetSystemMetrics(int nIndex);

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextLength(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int maxCount);

    [DllImport("user32.dll")]
    private static extern bool GetGUIThreadInfo(uint idThread, ref GUITHREADINFO info);

    [DllImport("user32.dll")]
    private static extern IntPtr GetParent(IntPtr hWnd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder className, int maxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int nIndex);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr OpenInputDesktop(uint dwFlags, bool inherit, uint access);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool GetUserObjectInformation(IntPtr hObj, int index, StringBuilder info, int length, out int requiredLength);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool CloseDesktop(IntPtr hObj);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern uint SendInput(uint inputCount, INPUT[] inputs, int inputSize);

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    [DllImport("user32.dll")]
    private static extern uint MapVirtualKey(uint code, uint mapType);

    public static int Main(string[] args)
    {
        try
        {
            EnsureDpiAwareness();
            if (args.Length == 1 && args[0] == "--probe")
            {
                return Probe();
            }
            if (args.Length == 1 && args[0] == "--inspect")
            {
                TargetWindow target = InspectForegroundWindow();
                WriteInspect(target);
                return 0;
            }
            if (args.Length == 1 && args[0] == "--execute")
            {
                return Execute(ReadRequest());
            }
            throw new ArgumentException("usage: NewWorldInputRunner.exe --probe | --inspect | --execute");
        }
        catch (InputRunnerException ex)
        {
            WriteError(ex.Code, ex.Message, ex.Executed);
            return ex.ExitCode;
        }
        catch (Exception ex)
        {
            WriteError("INPUT_INTERNAL_ERROR", ex.Message, false);
            return 125;
        }
    }

    private static void EnsureDpiAwareness()
    {
        // Per-monitor V2 keeps GetSystemMetrics and SendInput's normalized
        // coordinates in the same physical-pixel space on scaled displays.
        IntPtr perMonitorV2 = new IntPtr(-4);
        if (SetProcessDpiAwarenessContext(perMonitorV2))
        {
            return;
        }
        if (SetProcessDPIAware())
        {
            return;
        }
        throw new InputRunnerException(
            "DPI_AWARENESS_UNAVAILABLE",
            "unable to enable DPI awareness; refusing coordinate-based input",
            126,
            false);
    }

    private static int Probe()
    {
        int width = GetSystemMetrics(SM_CXSCREEN);
        int height = GetSystemMetrics(SM_CYSCREEN);
        int monitors = GetSystemMetrics(SM_CMONITORS);
        if (width < MIN_SCREEN_WIDTH || height < MIN_SCREEN_HEIGHT)
        {
            throw new InputRunnerException(
                "SCREEN_UNAVAILABLE",
                "screen metrics are unavailable or too small",
                124,
                false);
        }
        Console.WriteLine(
            "NW_INPUT_PROBE ok=1 monitors=" + monitors +
            " width=" + width +
            " height=" + height +
            " singleMonitor=" + (monitors == 1 ? "1" : "0"));
        return 0;
    }

    private static TargetWindow InspectForegroundWindow()
    {
        if (IsSecureDesktopActive())
        {
            throw new InputRunnerException(
                "SECURE_DESKTOP_BLOCKED",
                "the secure desktop (UAC prompt or lock screen) is active; Computer Use refuses all desktop input",
                121,
                false);
        }
        int width = GetSystemMetrics(SM_CXSCREEN);
        int height = GetSystemMetrics(SM_CYSCREEN);
        int monitorCount = GetSystemMetrics(SM_CMONITORS);
        if (width < MIN_SCREEN_WIDTH || height < MIN_SCREEN_HEIGHT)
        {
            throw new InputRunnerException(
                "SCREEN_UNAVAILABLE",
                "screen metrics are unavailable or too small",
                124,
                false);
        }
        if (monitorCount != 1)
        {
            throw new InputRunnerException(
                "MULTI_MONITOR_UNSUPPORTED",
                "Computer Use v1 requires exactly one display; found " + monitorCount,
                123,
                false);
        }

        IntPtr hwnd = GetForegroundWindow();
        if (hwnd == IntPtr.Zero)
        {
            throw new InputRunnerException(
                "NO_FOREGROUND_WINDOW",
                "no foreground window is available",
                122,
                false);
        }

        uint processId;
        GetWindowThreadProcessId(hwnd, out processId);
        if (processId == 0)
        {
            throw new InputRunnerException(
                "FOREGROUND_PROCESS_UNAVAILABLE",
                "unable to resolve the foreground process",
                122,
                false);
        }

        string processName;
        try
        {
            processName = Process.GetProcessById((int)processId).ProcessName;
        }
        catch (Exception ex)
        {
            throw new InputRunnerException(
                "FOREGROUND_PROCESS_UNAVAILABLE",
                "unable to inspect the foreground process: " + ex.Message,
                122,
                false);
        }
        if (string.IsNullOrWhiteSpace(processName))
        {
            throw new InputRunnerException(
                "FOREGROUND_PROCESS_UNAVAILABLE",
                "the foreground process name is empty",
                122,
                false);
        }
        if (SensitiveProcesses.Contains(processName))
        {
            throw new InputRunnerException(
                "SENSITIVE_PROCESS_BLOCKED",
                "Computer Use is blocked for sensitive process: " + processName,
                121,
                false);
        }

        int titleLength = Math.Min(GetWindowTextLength(hwnd), 512);
        StringBuilder title = new StringBuilder(Math.Max(1, titleLength + 1));
        if (titleLength > 0)
        {
            GetWindowText(hwnd, title, title.Capacity);
        }

        return new TargetWindow
        {
            Handle = hwnd.ToInt64(),
            ProcessId = processId,
            ProcessName = processName,
            Title = title.ToString(),
            ScreenWidth = width,
            ScreenHeight = height,
            MonitorCount = monitorCount,
            FocusPasswordField = IsFocusedControlPasswordEdit(),
        };
    }

    private static bool IsSecureDesktopActive()
    {
        // UAC prompts and the lock screen run on the "Winlogon" secure desktop.
        // Best effort: when the desktop cannot be inspected we do not block; the
        // sensitive-process list above still covers the common credential UIs.
        IntPtr desktop = IntPtr.Zero;
        try
        {
            desktop = OpenInputDesktop(0, false, DESKTOP_READOBJECTS);
            if (desktop == IntPtr.Zero) return false;
            StringBuilder name = new StringBuilder(256);
            int requiredLength;
            if (!GetUserObjectInformation(desktop, UOI_NAME, name, name.Capacity, out requiredLength)) return false;
            return string.Equals(name.ToString(), "Winlogon", StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
        finally
        {
            if (desktop != IntPtr.Zero) CloseDesktop(desktop);
        }
    }

    private static bool IsFocusedControlPasswordEdit()
    {
        try
        {
            IntPtr hwnd = GetForegroundWindow();
            if (hwnd == IntPtr.Zero) return false;
            // Win32: return value = owning thread id; out parameter = process id.
            uint processId;
            uint threadId = GetWindowThreadProcessId(hwnd, out processId);
            GUITHREADINFO info = new GUITHREADINFO();
            info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
            if (!GetGUIThreadInfo(threadId, ref info)) return false;
            if (info.hwndFocus == IntPtr.Zero) return false;
            return IsPasswordEditChain(info.hwndFocus);
        }
        catch
        {
            return false;
        }
    }

    private static bool IsPasswordEditChain(IntPtr start)
    {
        // Climb focused control -> ancestors: a password-styled EDIT anywhere in
        // the chain means keyboard input would land in a password surface.
        // Native Win32 / WinForms only; Chromium and WPF password fields are not
        // detectable this way and stay covered by the documented boundary.
        IntPtr current = start;
        for (int depth = 0; depth < 8 && current != IntPtr.Zero; depth++)
        {
            int style = GetWindowLongPtr(current, GWL_STYLE).ToInt32();
            if ((style & ES_PASSWORD) != 0) return true;
            current = GetParent(current);
        }
        return false;
    }

    private static void WriteInspect(TargetWindow target)
    {
        byte[] titleBytes = Encoding.UTF8.GetBytes(target.Title);
        Console.WriteLine(
            "NW_INPUT_INSPECT ok=1" +
            " monitors=" + target.MonitorCount +
            " width=" + target.ScreenWidth +
            " height=" + target.ScreenHeight +
            " hwnd=" + target.Handle.ToString(CultureInfo.InvariantCulture) +
            " pid=" + target.ProcessId.ToString(CultureInfo.InvariantCulture) +
            " process=" + EscapeToken(target.ProcessName) +
            " titleBase64=" + Convert.ToBase64String(titleBytes) +
            " focusPasswordField=" + (target.FocusPasswordField ? "1" : "0"));
    }

    private static ExecuteRequest ReadRequest()
    {
        string content = ReadBoundedStdin();
        Dictionary<string, string> values = new Dictionary<string, string>(StringComparer.Ordinal);
        string[] lines = content.Replace("\r\n", "\n").Replace('\r', '\n').Split('\n');
        foreach (string rawLine in lines)
        {
            if (rawLine.Length == 0)
            {
                continue;
            }
            int separator = rawLine.IndexOf('=');
            if (separator <= 0)
            {
                throw new InputRunnerException("INVALID_REQUEST", "malformed input request line", 120, false);
            }
            string key = rawLine.Substring(0, separator);
            string value = rawLine.Substring(separator + 1);
            if (values.ContainsKey(key))
            {
                throw new InputRunnerException("INVALID_REQUEST", "duplicate field: " + key, 120, false);
            }
            values[key] = value;
        }

        ExecuteRequest request = new ExecuteRequest
        {
            Action = Require(values, "action").ToLowerInvariant(),
            Handle = ParseLong(Require(values, "hwnd"), "hwnd"),
            ProcessId = ParseUInt(Require(values, "pid"), "pid"),
            TitleHash = Require(values, "titleHash"),
        };

        if (values.ContainsKey("x"))
        {
            request.X = ParseNormalizedCoordinate(values["x"], "x");
        }
        if (values.ContainsKey("y"))
        {
            request.Y = ParseNormalizedCoordinate(values["y"], "y");
        }
        if (values.ContainsKey("toX"))
        {
            request.ToX = ParseNormalizedCoordinate(values["toX"], "toX");
        }
        if (values.ContainsKey("toY"))
        {
            request.ToY = ParseNormalizedCoordinate(values["toY"], "toY");
        }
        if (values.ContainsKey("deltaY"))
        {
            int delta;
            if (!int.TryParse(values["deltaY"], NumberStyles.Integer, CultureInfo.InvariantCulture, out delta))
            {
                throw new InputRunnerException("INVALID_REQUEST", "deltaY must be an integer", 120, false);
            }
            if (delta == 0 || Math.Abs(delta) > MAX_DELTA)
            {
                throw new InputRunnerException(
                    "INVALID_REQUEST",
                    "deltaY must be between -" + MAX_DELTA + " and " + MAX_DELTA + " and cannot be zero",
                    120,
                    false);
            }
            request.DeltaY = delta;
        }
        if (values.ContainsKey("key"))
        {
            request.Key = values["key"];
        }
        if (values.ContainsKey("textBase64"))
        {
            try
            {
                request.Text = Encoding.UTF8.GetString(Convert.FromBase64String(values["textBase64"]));
            }
            catch (FormatException)
            {
                throw new InputRunnerException("INVALID_REQUEST", "textBase64 is invalid", 120, false);
            }
        }

        ValidateRequest(request, values);
        return request;
    }

    private static string ReadBoundedStdin()
    {
        StringBuilder builder = new StringBuilder();
        char[] buffer = new char[1024];
        int read;
        while ((read = Console.In.Read(buffer, 0, buffer.Length)) > 0)
        {
            builder.Append(buffer, 0, read);
            if (builder.Length > MAX_STDIN_CHARS)
            {
                throw new InputRunnerException(
                    "REQUEST_TOO_LARGE",
                    "input request exceeds " + MAX_STDIN_CHARS + " characters",
                    120,
                    false);
            }
        }
        return builder.ToString();
    }

    private static void ValidateRequest(ExecuteRequest request, Dictionary<string, string> values)
    {
        switch (request.Action)
        {
            case "click":
            case "double-click":
                RequireCoordinates(request.X, request.Y, "x", "y");
                RejectUnexpected(values, "action", "hwnd", "pid", "titleHash", "x", "y");
                break;
            case "scroll":
                RequireCoordinates(request.X, request.Y, "x", "y");
                if (request.DeltaY == 0)
                {
                    throw new InputRunnerException("INVALID_REQUEST", "scroll requires deltaY", 120, false);
                }
                RejectUnexpected(values, "action", "hwnd", "pid", "titleHash", "x", "y", "deltaY");
                break;
            case "drag":
                RequireCoordinates(request.X, request.Y, "x", "y");
                RequireCoordinates(request.ToX, request.ToY, "toX", "toY");
                RejectUnexpected(values, "action", "hwnd", "pid", "titleHash", "x", "y", "toX", "toY");
                break;
            case "type":
                if (string.IsNullOrEmpty(request.Text))
                {
                    throw new InputRunnerException("INVALID_REQUEST", "type requires non-empty text", 120, false);
                }
                if (request.Text.Length > MAX_TYPE_CHARS)
                {
                    throw new InputRunnerException(
                        "TEXT_TOO_LONG",
                        "type text exceeds " + MAX_TYPE_CHARS + " characters",
                        120,
                        false);
                }
                RejectUnexpected(values, "action", "hwnd", "pid", "titleHash", "textBase64");
                break;
            case "key-press":
                if (string.IsNullOrWhiteSpace(request.Key))
                {
                    throw new InputRunnerException("INVALID_REQUEST", "key-press requires key", 120, false);
                }
                ParseKeySequence(request.Key);
                RejectUnexpected(values, "action", "hwnd", "pid", "titleHash", "key");
                break;
            default:
                throw new InputRunnerException("UNSUPPORTED_ACTION", "unsupported action: " + request.Action, 120, false);
        }
    }

    private static int Execute(ExecuteRequest request)
    {
        TargetWindow target = InspectForegroundWindow();
        if (target.Handle != request.Handle)
        {
            throw new InputRunnerException(
                "TARGET_WINDOW_CHANGED",
                "foreground window changed after approval",
                119,
                false);
        }
        if (target.ProcessId != request.ProcessId)
        {
            throw new InputRunnerException(
                "TARGET_PROCESS_CHANGED",
                "foreground process changed after approval",
                119,
                false);
        }
        if (!string.Equals(
                ComputeSha256Hex(target.Title),
                request.TitleHash,
                StringComparison.OrdinalIgnoreCase))
        {
            throw new InputRunnerException(
                "TARGET_TITLE_CHANGED",
                "foreground window title changed after approval",
                119,
                false);
        }

        // Keyboard input goes to whatever control currently has focus. If that
        // control is a native password edit, refuse instead of risking secret capture.
        if ((request.Action == "type" || request.Action == "key-press") && IsFocusedControlPasswordEdit())
        {
            throw new InputRunnerException(
                "PASSWORD_FIELD_BLOCKED",
                "the focused control is a native password edit; Computer Use refuses to send input into it",
                121,
                false);
        }

        bool executed = false;
        try
        {
            switch (request.Action)
            {
                case "click":
                    Click(request.X, request.Y, 1, target.ScreenWidth, target.ScreenHeight);
                    executed = true;
                    break;
                case "double-click":
                    Click(request.X, request.Y, 2, target.ScreenWidth, target.ScreenHeight);
                    executed = true;
                    break;
                case "scroll":
                    Scroll(request.X, request.Y, request.DeltaY, target.ScreenWidth, target.ScreenHeight);
                    executed = true;
                    break;
                case "drag":
                    Drag(
                        request.X,
                        request.Y,
                        request.ToX,
                        request.ToY,
                        target.ScreenWidth,
                        target.ScreenHeight);
                    executed = true;
                    break;
                case "type":
                    TypeText(request.Text);
                    executed = true;
                    break;
                case "key-press":
                    PressKeySequence(request.Key);
                    executed = true;
                    break;
            }
        }
        catch (InputRunnerException ex)
        {
            throw new InputRunnerException(ex.Code, ex.Message, ex.ExitCode, executed);
        }

        TargetWindow after = TryInspectForegroundWindow();
        if (after == null || after.Handle != target.Handle || after.ProcessId != target.ProcessId)
        {
            throw new InputRunnerException(
                "TARGET_CHANGED_AFTER_ACTION",
                "foreground window changed during input; the action may already have been delivered",
                118,
                executed);
        }

        Console.WriteLine(
            "NW_INPUT_OK action=" + EscapeToken(request.Action) +
            " executed=" + (executed ? "1" : "0") +
            " hwnd=" + target.Handle.ToString(CultureInfo.InvariantCulture) +
            " pid=" + target.ProcessId.ToString(CultureInfo.InvariantCulture));
        return 0;
    }

    private static TargetWindow TryInspectForegroundWindow()
    {
        try
        {
            return InspectForegroundWindow();
        }
        catch
        {
            return null;
        }
    }

    private static string ComputeSha256Hex(string value)
    {
        using (SHA256 sha256 = SHA256.Create())
        {
            byte[] digest = sha256.ComputeHash(Encoding.UTF8.GetBytes(value));
            StringBuilder builder = new StringBuilder(digest.Length * 2);
            foreach (byte item in digest)
            {
                builder.Append(item.ToString("x2", CultureInfo.InvariantCulture));
            }
            return builder.ToString();
        }
    }

    private static void Click(int x, int y, int count, int width, int height)
    {
        int px = MapCoordinate(x, width);
        int py = MapCoordinate(y, height);
        List<INPUT> inputs = new List<INPUT>();
        inputs.Add(MouseInput(px, py, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0));
        for (int i = 0; i < count; i++)
        {
            inputs.Add(MouseInput(px, py, MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0));
            inputs.Add(MouseInput(px, py, MOUSEEVENTF_LEFTUP | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0));
        }
        SendAll(inputs);
    }

    private static void Scroll(int x, int y, int deltaY, int width, int height)
    {
        int px = MapCoordinate(x, width);
        int py = MapCoordinate(y, height);
        List<INPUT> inputs = new List<INPUT>();
        inputs.Add(MouseInput(px, py, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0));
        inputs.Add(MouseInput(
            px,
            py,
            MOUSEEVENTF_WHEEL | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
            unchecked((uint)deltaY)));
        SendAll(inputs);
    }

    private static void Drag(int x, int y, int toX, int toY, int width, int height)
    {
        int startX = MapCoordinate(x, width);
        int startY = MapCoordinate(y, height);
        int endX = MapCoordinate(toX, width);
        int endY = MapCoordinate(toY, height);
        List<INPUT> inputs = new List<INPUT>();
        inputs.Add(MouseInput(startX, startY, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0));
        inputs.Add(MouseInput(startX, startY, MOUSEEVENTF_LEFTDOWN | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0));
        SendAll(inputs);
        for (int step = 1; step <= DRAG_STEPS; step++)
        {
            int px = startX + ((endX - startX) * step / DRAG_STEPS);
            int py = startY + ((endY - startY) * step / DRAG_STEPS);
            SendAll(new List<INPUT>
            {
                MouseInput(px, py, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0),
            });
            Thread.Sleep(8);
        }
        SendAll(new List<INPUT>
        {
            MouseInput(endX, endY, MOUSEEVENTF_LEFTUP | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, 0),
        });
    }

    private static void TypeText(string text)
    {
        foreach (char ch in text)
        {
            if (ch == '\r')
            {
                continue;
            }
            if (ch == '\n')
            {
                SendVirtualKey(0x0D, false);
                SendVirtualKey(0x0D, true);
                continue;
            }
            if (ch == '\t')
            {
                SendVirtualKey(0x09, false);
                SendVirtualKey(0x09, true);
                continue;
            }
            if (char.IsControl(ch))
            {
                throw new InputRunnerException(
                    "UNSUPPORTED_TEXT_CONTROL",
                    "type text contains an unsupported control character",
                    120,
                    true);
            }
            SendAll(new List<INPUT>
            {
                UnicodeInput(ch, false),
                UnicodeInput(ch, true),
            });
        }
    }

    private static void PressKeySequence(string sequence)
    {
        List<ushort> keys = ParseKeySequence(sequence);
        List<INPUT> down = new List<INPUT>();
        List<INPUT> up = new List<INPUT>();
        foreach (ushort key in keys)
        {
            down.Add(VirtualKeyInput(key, false));
        }
        for (int i = keys.Count - 1; i >= 0; i--)
        {
            up.Add(VirtualKeyInput(keys[i], true));
        }
        SendAll(down);
        Thread.Sleep(20);
        SendAll(up);
    }

    private static List<ushort> ParseKeySequence(string sequence)
    {
        string[] parts = sequence.Trim().Split('+');
        if (parts.Length == 0 || parts.Length > 3)
        {
            throw new InputRunnerException(
                "UNSUPPORTED_KEY",
                "key sequence must contain one key and at most two modifiers",
                120,
                false);
        }

        List<ushort> modifiers = new List<ushort>();
        ushort primary = 0;
        HashSet<ushort> seen = new HashSet<ushort>();
        foreach (string rawPart in parts)
        {
            string part = rawPart.Trim().ToUpperInvariant();
            ushort key;
            if (!TryParseKey(part, out key))
            {
                throw new InputRunnerException("UNSUPPORTED_KEY", "unsupported key: " + rawPart, 120, false);
            }
            if (key == 0x12)
            {
                // Alt combos can invoke window/system commands (Alt+Tab,
                // Alt+F4, Alt+Space). They stay out of the v1 allowlist.
                throw new InputRunnerException(
                    "UNSUPPORTED_KEY",
                    "Alt combinations are disabled in Computer Use v1",
                    120,
                    false);
            }
            if (key == 0x10 || key == 0x11)
            {
                modifiers.Add(key);
            }
            else
            {
                if (primary != 0)
                {
                    throw new InputRunnerException(
                        "UNSUPPORTED_KEY",
                        "key sequence may contain only one non-modifier key",
                        120,
                        false);
                }
                primary = key;
            }
            if (!seen.Add(key))
            {
                throw new InputRunnerException("UNSUPPORTED_KEY", "duplicate key in sequence", 120, false);
            }
        }
        if (primary == 0)
        {
            throw new InputRunnerException("UNSUPPORTED_KEY", "key sequence has no primary key", 120, false);
        }
        modifiers.Add(primary);
        return modifiers;
    }

    private static bool TryParseKey(string value, out ushort key)
    {
        if (value.Length == 1)
        {
            char ch = value[0];
            if (ch >= 'A' && ch <= 'Z')
            {
                key = (ushort)ch;
                return true;
            }
            if (ch >= '0' && ch <= '9')
            {
                key = (ushort)ch;
                return true;
            }
        }
        return NamedVirtualKeys.TryGetValue(value, out key);
    }

    private static INPUT MouseInput(int px, int py, uint flags, uint data)
    {
        return new INPUT
        {
            type = INPUT_MOUSE,
            u = new INPUTUNION
            {
                mi = new MOUSEINPUT
                {
                    dx = ToAbsoluteCoordinate(px, GetSystemMetrics(SM_CXSCREEN)),
                    dy = ToAbsoluteCoordinate(py, GetSystemMetrics(SM_CYSCREEN)),
                    mouseData = data,
                    dwFlags = flags,
                    time = 0,
                    dwExtraInfo = IntPtr.Zero,
                },
            },
        };
    }

    private static INPUT VirtualKeyInput(ushort key, bool keyUp)
    {
        return new INPUT
        {
            type = INPUT_KEYBOARD,
            u = new INPUTUNION
            {
                ki = new KEYBDINPUT
                {
                    wVk = key,
                    wScan = (ushort)MapVirtualKey(key, MAPVK_VK_TO_VSC),
                    dwFlags = keyUp ? KEYEVENTF_KEYUP : 0,
                    time = 0,
                    dwExtraInfo = IntPtr.Zero,
                },
            },
        };
    }

    private static INPUT UnicodeInput(char ch, bool keyUp)
    {
        return new INPUT
        {
            type = INPUT_KEYBOARD,
            u = new INPUTUNION
            {
                ki = new KEYBDINPUT
                {
                    wVk = 0,
                    wScan = ch,
                    dwFlags = KEYEVENTF_UNICODE | (keyUp ? KEYEVENTF_KEYUP : 0),
                    time = 0,
                    dwExtraInfo = IntPtr.Zero,
                },
            },
        };
    }

    private static void SendVirtualKey(ushort key, bool keyUp)
    {
        SendAll(new List<INPUT> { VirtualKeyInput(key, keyUp) });
    }

    private static void SendAll(List<INPUT> inputs)
    {
        if (inputs.Count == 0)
        {
            return;
        }
        uint sent = SendInput(
            (uint)inputs.Count,
            inputs.ToArray(),
            Marshal.SizeOf(typeof(INPUT)));
        if (sent != inputs.Count)
        {
            throw new InputRunnerException(
                "SEND_INPUT_FAILED",
                "SendInput accepted " + sent + " of " + inputs.Count + " events (error " +
                Marshal.GetLastWin32Error().ToString(CultureInfo.InvariantCulture) + ")",
                117,
                true);
        }
        Thread.Sleep(12);
    }

    private static int MapCoordinate(int normalized, int dimension)
    {
        if (normalized < 0 || normalized > 999)
        {
            throw new InputRunnerException(
                "INVALID_COORDINATE",
                "normalized coordinate must be within 0..999",
                120,
                false);
        }
        if (dimension <= 1)
        {
            return 0;
        }
        return (int)Math.Round(normalized * (dimension - 1) / 999.0, MidpointRounding.AwayFromZero);
    }

    private static int ToAbsoluteCoordinate(int pixel, int dimension)
    {
        if (dimension <= 1)
        {
            return 0;
        }
        long value = ((long)pixel * 65535L + (dimension - 1) / 2) / (dimension - 1);
        if (value < 0)
        {
            return 0;
        }
        if (value > 65535)
        {
            return 65535;
        }
        return (int)value;
    }

    private static void RequireCoordinates(int x, int y, string xName, string yName)
    {
        if (x < 0 || y < 0)
        {
            throw new InputRunnerException(
                "INVALID_REQUEST",
                "missing coordinate fields: " + xName + ", " + yName,
                120,
                false);
        }
    }

    private static void RejectUnexpected(Dictionary<string, string> values, params string[] allowed)
    {
        HashSet<string> allowedSet = new HashSet<string>(allowed, StringComparer.Ordinal);
        foreach (string key in values.Keys)
        {
            if (!allowedSet.Contains(key))
            {
                throw new InputRunnerException(
                    "INVALID_REQUEST",
                    "unexpected field for action: " + key,
                    120,
                    false);
            }
        }
    }

    private static string Require(Dictionary<string, string> values, string key)
    {
        string value;
        if (!values.TryGetValue(key, out value) || string.IsNullOrWhiteSpace(value))
        {
            throw new InputRunnerException("INVALID_REQUEST", "missing field: " + key, 120, false);
        }
        return value;
    }

    private static long ParseLong(string value, string field)
    {
        long parsed;
        if (!long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed) || parsed <= 0)
        {
            throw new InputRunnerException("INVALID_REQUEST", field + " must be a positive integer", 120, false);
        }
        return parsed;
    }

    private static uint ParseUInt(string value, string field)
    {
        uint parsed;
        if (!uint.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed) || parsed == 0)
        {
            throw new InputRunnerException("INVALID_REQUEST", field + " must be a positive integer", 120, false);
        }
        return parsed;
    }

    private static int ParseNormalizedCoordinate(string value, string field)
    {
        int parsed;
        if (!int.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed) ||
            parsed < 0 ||
            parsed > 999)
        {
            throw new InputRunnerException(
                "INVALID_COORDINATE",
                field + " must be within 0..999",
                120,
                false);
        }
        return parsed;
    }

    private static string EscapeToken(string value)
    {
        return Convert.ToBase64String(Encoding.UTF8.GetBytes(value ?? ""));
    }

    private static void WriteError(string code, string message, bool executed)
    {
        Console.WriteLine(
            "NW_INPUT_ERROR code=" + EscapeToken(code) +
            " message=" + EscapeToken(message) +
            " executed=" + (executed ? "1" : "0"));
    }

    private sealed class InputRunnerException : Exception
    {
        public string Code { get; private set; }
        public int ExitCode { get; private set; }
        public bool Executed { get; private set; }

        public InputRunnerException(string code, string message, int exitCode, bool executed)
            : base(message)
        {
            Code = code;
            ExitCode = exitCode;
            Executed = executed;
        }
    }
}
