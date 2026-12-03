using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

public static class CodexStatusbarWindows {
    private const int GWL_EXSTYLE = -20;
    private const long WS_EX_TOPMOST = 0x8L;
    private const long WS_EX_TOOLWINDOW = 0x80L;
    private const long WS_EX_LAYERED = 0x80000L;
    private const uint GW_HWNDPREV = 3;
    private const uint GW_OWNER = 4;
    private const int DWMWA_EXTENDED_FRAME_BOUNDS = 9;
    private const int PROCESS_PER_MONITOR_DPI_AWARE = 2;
    private const uint PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
    private const uint SYNCHRONIZE = 0x00100000;
    private const uint WAIT_INFINITE = 0xFFFFFFFF;
    private const uint WAIT_OBJECT_0 = 0x00000000;

    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
    public delegate bool EnumProc(IntPtr hwnd, IntPtr data);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr data);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
    [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] public static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("dwmapi.dll")] public static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT rect, int size);
    [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("shcore.dll")] private static extern int SetProcessDpiAwareness(int awareness);
    [DllImport("user32.dll")] private static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] private static extern uint GetDpiForWindow(IntPtr hwnd);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern IntPtr OpenProcess(uint desiredAccess, bool inheritHandle, uint processId);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError=true)] private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] private static extern bool QueryFullProcessImageNameW(IntPtr process, uint flags, StringBuilder text, ref uint size);

    private static string Inv(long value) { return value.ToString(CultureInfo.InvariantCulture); }
    private static string Inv(uint value) { return value.ToString(CultureInfo.InvariantCulture); }
    private static string Inv(int value) { return value.ToString(CultureInfo.InvariantCulture); }

    public static void EnableDpiAwareness() {
        try {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        } catch (EntryPointNotFoundException) { }
        catch { }
        try {
            if (SetProcessDpiAwareness(PROCESS_PER_MONITOR_DPI_AWARE) == 0) return;
        } catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
        catch { }
        try { SetProcessDPIAware(); } catch { }
    }

    public static double GetWindowScale(IntPtr hwnd) {
        if (hwnd == IntPtr.Zero) return 1.0;
        try {
            uint dpi = GetDpiForWindow(hwnd);
            if (dpi >= 72 && dpi <= 960) return dpi / 96.0;
        } catch (EntryPointNotFoundException) { }
        catch { }
        return 1.0;
    }

    public static bool IsProcessRunning(int pid) {
        if (pid <= 0) return false;
        try { using (var process = Process.GetProcessById(pid)) { return !process.HasExited; } }
        catch { return false; }
    }

    public static void WaitForParentExit(int pid) {
        if (pid <= 0) return;
        IntPtr handle = IntPtr.Zero;
        try {
            handle = OpenProcess(SYNCHRONIZE, false, (uint)pid);
            if (handle != IntPtr.Zero) {
                uint wait = WaitForSingleObject(handle, WAIT_INFINITE);
                if (wait == WAIT_OBJECT_0) return;
            }
        } catch { }
        finally {
            if (handle != IntPtr.Zero) CloseHandle(handle);
        }
        while (IsProcessRunning(pid)) System.Threading.Thread.Sleep(1000);
    }

    private static string QueryProcessImagePath(uint pid) {
        if (pid == 0) return null;
        IntPtr handle = IntPtr.Zero;
        try {
            handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
            if (handle == IntPtr.Zero) return null;
            uint capacity = 1024;
            var buffer = new StringBuilder((int)capacity);
            if (QueryFullProcessImageNameW(handle, 0, buffer, ref capacity)) return buffer.ToString();
        } catch { }
        finally {
            if (handle != IntPtr.Zero) CloseHandle(handle);
        }
        return null;
    }

    public static string InspectOverlay(long handle, long competitor) {
        var window = new IntPtr(handle);
        bool competitorAbove = false, desktopAbove = false;
        IntPtr above = GetWindow(window, GW_HWNDPREV);
        for (int i = 0; above != IntPtr.Zero && i < 1024; i++, above = GetWindow(above, GW_HWNDPREV)) {
            if (above.ToInt64() == competitor) competitorAbove = true;
            if (!IsWindowVisible(above)) continue;
            uint pid; GetWindowThreadProcessId(above, out pid);
            if (pid == 0) continue;
            try {
                using (var process = Process.GetProcessById((int)pid)) {
                    if (process.ProcessName.Equals("seelen-ui", StringComparison.OrdinalIgnoreCase)) desktopAbove = true;
                }
            } catch { }
        }
        return "{\"topmost\":" + ((GetWindowLongPtr(window, GWL_EXSTYLE).ToInt64() & WS_EX_TOPMOST) != 0 ? "true" : "false") +
            ",\"competitorAbove\":" + (competitorAbove ? "true" : "false") + ",\"desktopAbove\":" + (desktopAbove ? "true" : "false") +
            ",\"foreground\":" + Inv(GetForegroundWindow().ToInt64()) + "}";
    }

    public static bool IsCodexProcess(uint pid) {
        if (pid == 0) return false;
        try {
            using (var process = Process.GetProcessById((int)pid)) {
                string name = process.ProcessName;
                if (name.Equals("Codex", StringComparison.OrdinalIgnoreCase)) return true;
                if (!name.Equals("ChatGPT", StringComparison.OrdinalIgnoreCase)) return false;
                string executable = QueryProcessImagePath(pid);
                if (string.IsNullOrEmpty(executable)) executable = process.MainModule.FileName;
                return executable.IndexOf("OpenAI.Codex", StringComparison.OrdinalIgnoreCase) >= 0 ||
                    executable.IndexOf("\\Codex\\", StringComparison.OrdinalIgnoreCase) >= 0;
            }
        } catch { return false; }
    }

    public static string Hidden(bool ownForeground = false) {
        var counts = new Dictionary<uint, int>();
        var codexCache = new Dictionary<uint, bool>();
        EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
            if (!IsWindowVisible(hwnd) || GetWindow(hwnd, GW_OWNER) != IntPtr.Zero) return true;
            var cls = new StringBuilder(128); GetClassName(hwnd, cls, cls.Capacity);
            if (cls.ToString() != "Chrome_WidgetWin_1") return true;
            var style = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
            if ((style & (WS_EX_TOOLWINDOW | WS_EX_LAYERED)) != 0) return true;
            RECT rect; if (!GetWindowRect(hwnd, out rect)) return true;
            if (!IsIconic(hwnd) && (rect.Right - rect.Left < 350 || rect.Bottom - rect.Top < 250)) return true;
            uint candidatePid; GetWindowThreadProcessId(hwnd, out candidatePid);
            if (candidatePid == 0) return true;
            bool isCodex;
            if (!codexCache.TryGetValue(candidatePid, out isCodex)) {
                isCodex = IsCodexProcess(candidatePid);
                codexCache[candidatePid] = isCodex;
            }
            if (!isCodex) return true;
            counts[candidatePid] = counts.ContainsKey(candidatePid) ? counts[candidatePid] + 1 : 1;
            return true;
        }, IntPtr.Zero);
        uint processId = 0; int count = 0;
        foreach (var pair in counts) { processId = pair.Key; count += pair.Value; }
        if (counts.Count != 1) processId = 0;
        return "{\"visible\":false,\"ownForeground\":" + (ownForeground ? "true" : "false") +
            ",\"processId\":" + Inv(processId) + ",\"windowCount\":" + Inv(count) + "}";
    }

    public static string Sample(int ownPid, long probeWindow) {
        var foreground = probeWindow == 0 ? GetForegroundWindow() : new IntPtr(probeWindow);
        if (foreground == IntPtr.Zero) return Hidden();
        uint pid;
        GetWindowThreadProcessId(foreground, out pid);
        if (pid == 0) return Hidden();
        if (ownPid > 0 && pid == (uint)ownPid) return Hidden(true);
        if (!IsCodexProcess(pid)) return Hidden();
        IntPtr host = IntPtr.Zero;
        long bestArea = 0;
        RECT best = new RECT();
        int windowCount = 0;
        EnumWindows(delegate(IntPtr hwnd, IntPtr data) {
            uint candidatePid;
            GetWindowThreadProcessId(hwnd, out candidatePid);
            if (candidatePid != pid || !IsWindowVisible(hwnd) || IsIconic(hwnd) || GetWindow(hwnd, GW_OWNER) != IntPtr.Zero) return true;
            var cls = new StringBuilder(128);
            GetClassName(hwnd, cls, cls.Capacity);
            if (cls.ToString() != "Chrome_WidgetWin_1") return true;
            var style = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
            if ((style & (WS_EX_TOOLWINDOW | WS_EX_LAYERED)) != 0) return true;
            RECT windowRect;
            if (!GetWindowRect(hwnd, out windowRect)) return true;
            RECT rect;
            // Updated Desktop windows can report stale/tiny DWM frame bounds.
            // Keep the real window rectangle when those bounds are implausible.
            if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT))) != 0 ||
                Math.Abs(rect.Left - windowRect.Left) > 64 || Math.Abs(rect.Top - windowRect.Top) > 64 ||
                Math.Abs(rect.Right - windowRect.Right) > 64 || Math.Abs(rect.Bottom - windowRect.Bottom) > 64)
                rect = windowRect;
            int width = rect.Right - rect.Left, height = rect.Bottom - rect.Top;
            if (width < 350 || height < 250) return true;
            windowCount++;
            long area = (long)width * height;
            if (hwnd == foreground || (host != foreground && area > bestArea)) { host = hwnd; best = rect; bestArea = area; }
            return true;
        }, IntPtr.Zero);
        if (host == IntPtr.Zero) return Hidden();
        return "{\"visible\":true,\"processId\":" + Inv(pid) + ",\"windowCount\":" + Inv(windowCount) + ",\"handle\":" + Inv(host.ToInt64()) +
            ",\"x\":" + Inv(best.Left) + ",\"y\":" + Inv(best.Top) +
            ",\"width\":" + Inv(best.Right - best.Left) + ",\"height\":" + Inv(best.Bottom - best.Top) + "}";
    }
}
