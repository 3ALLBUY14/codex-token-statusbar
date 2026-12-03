using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;

internal static class WindowHelper {
    private static readonly object TargetLock = new object();
    private static long targetHandle;
    private static int targetPid;
    private static bool trackComposer;
    private static string dockTarget = "composer";
    private static int ownerPid;
    private static StreamWriter output;

    private static bool ParentAlive() { return ownerPid == 0 || CodexStatusbarWindows.IsProcessRunning(ownerPid); }
    private static void Write(string json) { output.WriteLine(json); output.Flush(); }
    private static bool IsFinite(double value) { return !double.IsNaN(value) && !double.IsInfinity(value); }
    private static bool IsFiniteRect(Rect rect) {
        return !rect.IsEmpty && IsFinite(rect.X) && IsFinite(rect.Y) && IsFinite(rect.Width) && IsFinite(rect.Height) && rect.Width >= 0 && rect.Height >= 0;
    }

    private static long Number(string[] args, string key) {
        int index = Array.IndexOf(args, key); long value;
        return index >= 0 && index + 1 < args.Length && long.TryParse(args[index + 1], out value) && value >= 0 ? value : 0;
    }

    [MTAThread]
    public static int Main(string[] args) {
        ownerPid = (int)Math.Min(int.MaxValue, Number(args, "--owner"));
        bool once = Array.IndexOf(args, "--once") >= 0;
        if (!once && ownerPid == 0) return 2;
        try { output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)); } catch { return 3; }
        CodexStatusbarWindows.EnableDpiAwareness();
        if (!once && ownerPid > 0) {
            var parentMonitor = new Thread(delegate() {
                CodexStatusbarWindows.WaitForParentExit(ownerPid);
                Environment.Exit(0);
            });
            parentMonitor.IsBackground = true; parentMonitor.Start();
        }
        try {
            if (once && Number(args, "--layer-handle") != 0) Write(CodexStatusbarWindows.InspectOverlay(Number(args, "--layer-handle"), Number(args, "--above-handle")));
            else if (Array.IndexOf(args, "--title") >= 0) RunTitles();
            else RunGeometry(once, Number(args, "--probe-handle"));
            return 0;
        } catch (Exception ex) {
            try { Console.Error.WriteLine(ex.GetType().Name); } catch { }
            return 1;
        }
    }

    private static void RunGeometry(bool once, long probe) {
        string previous = null; DateTime lastOutput = DateTime.MinValue;
        do {
            string sample = CodexStatusbarWindows.Sample(ownerPid, once ? probe : 0);
            DateTime now = DateTime.UtcNow;
            if (sample != previous || (now - lastOutput).TotalSeconds >= 2) { Write(sample); previous = sample; lastOutput = now; }
            if (!once) Thread.Sleep(sample.Contains("\"visible\":true") || sample.Contains("\"ownForeground\":true") ? 250 : 1000);
        } while (!once && ParentAlive());
    }

    private static void RunTitles() {
        var reader = new Thread(delegate() {
            var parser = new JavaScriptSerializer(); parser.MaxJsonLength = 4096;
            try {
                var inputStream = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
                string line;
                while ((line = inputStream.ReadLine()) != null) {
                    try {
                        var input = parser.Deserialize<Dictionary<string, object>>(line);
                        long handle = Convert.ToInt64(input["handle"]); int pid = Convert.ToInt32(input["processId"]);
                        bool composer = input.ContainsKey("composer") && input["composer"] is bool && (bool)input["composer"];
                        string dock = input.ContainsKey("dockTarget") && Convert.ToString(input["dockTarget"]) == "titlebar" ? "titlebar" : "composer";
                        lock (TargetLock) {
                            targetHandle = Math.Max(0, handle);
                            targetPid = Math.Max(0, pid);
                            trackComposer = composer;
                            dockTarget = dock;
                            Monitor.Pulse(TargetLock);
                        }
                    } catch { }
                }
            } catch { }
            Environment.Exit(0);
        });
        reader.IsBackground = true; reader.Start();
        var serializer = new JavaScriptSerializer();
        string previous = null; DateTime lastOutput = DateTime.MinValue;
        while (ParentAlive()) {
            long handle; int pid; bool composerEnabled; string dock;
            lock (TargetLock) { handle = targetHandle; pid = targetPid; composerEnabled = trackComposer; dock = dockTarget; }
            string title = null; bool unavailable = false;
            object composer = null;
            if (handle != 0 && pid != 0) {
                try {
                    var hwnd = new IntPtr(handle);
                    uint actualPid; CodexStatusbarWindows.GetWindowThreadProcessId(hwnd, out actualPid);
                    if (actualPid != (uint)pid || !CodexStatusbarWindows.IsCodexProcess(actualPid)) throw new InvalidOperationException();
                    var element = AutomationElement.FromHandle(hwnd);
                    var docCache = new CacheRequest();
                    docCache.Add(AutomationElement.NameProperty);
                    using (docCache.Activate()) {
                        var condition = new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document);
                        var document = element.FindFirst(TreeScope.Descendants, condition);
                        if (document != null) title = document.Cached.Name;
                    }
                    if (title != null && title.Length > 2048) title = null;
                    if (composerEnabled) {
                        try { composer = dock == "titlebar" ? ReadTitlebar(element, hwnd) : ReadComposer(element); }
                        catch { composer = null; }
                    }
                } catch { unavailable = true; }
            }
            lock (TargetLock) { if (handle != targetHandle || pid != targetPid || composerEnabled != trackComposer || dock != dockTarget) continue; }
            string sample = null;
            try {
                sample = serializer.Serialize(new { handle = handle, processId = pid, documentTitle = title, idle = handle == 0, unavailable = unavailable, composer = composer, dockTarget = dock });
            } catch {
                try {
                    sample = serializer.Serialize(new { handle = handle, processId = pid, documentTitle = title, idle = handle == 0, unavailable = true, composer = (object)null, dockTarget = dock });
                } catch { }
            }
            if (sample != null) {
                DateTime now = DateTime.UtcNow;
                if (sample != previous || (now - lastOutput).TotalSeconds >= 2) { Write(sample); previous = sample; lastOutput = now; }
            }
            lock (TargetLock) {
                if (handle == targetHandle && pid == targetPid && composerEnabled == trackComposer && dock == dockTarget) {
                    Monitor.Wait(TargetLock, handle == 0 ? 1000 : 750);
                }
            }
        }
    }

    private static void CollectTitlebarControls(AutomationElement node, int depth, List<AutomationElement> menus, List<AutomationElement> captions) {
        if (node == null || depth > 6 || (menus.Count >= 16 && captions.Count >= 12)) return;
        AutomationElement child = null;
        try { child = TreeWalker.ControlViewWalker.GetFirstChild(node); } catch { return; }
        int visited = 0;
        while (child != null && visited < 64) {
            visited++;
            try {
                var controlType = child.Current.ControlType;
                if (controlType == ControlType.Document) {
                    child = TreeWalker.ControlViewWalker.GetNextSibling(child);
                    continue;
                }
                if (controlType == ControlType.MenuBar && menus.Count < 16) menus.Add(child);
                if (captions.Count < 12 && (child.Current.ClassName ?? "") == "ChromeNodeCaptionButton") captions.Add(child);
                if (depth < 6) CollectTitlebarControls(child, depth + 1, menus, captions);
            } catch (ElementNotAvailableException) { }
            catch { }
            try { child = TreeWalker.ControlViewWalker.GetNextSibling(child); } catch { break; }
        }
    }

    // Use actual menu/caption control bounds; never infer a slot over window buttons.
    private static object ReadTitlebar(AutomationElement root, IntPtr hwnd) {
        if (CodexStatusbarWindows.IsIconic(hwnd)) return null;
        var host = root.Current.BoundingRectangle;
        double scale = CodexStatusbarWindows.GetWindowScale(hwnd);
        if (!IsFiniteRect(host) || host.Width < 350 * scale || host.Height < 250 * scale) return null;
        double maxTopOffset = 100 * scale;
        double maxMenuHeight = 100 * scale;
        double maxBottomOffset = 120 * scale;
        double minSlotWidth = 200 * scale;
        double minSlotHeight = 20 * scale;
        double maxSlotHeight = 120 * scale;

        var menus = new List<AutomationElement>();
        var buttons = new List<AutomationElement>();
        CollectTitlebarControls(root, 0, menus, buttons);
        if (menus.Count == 0) {
            var fallbackMenus = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.MenuBar));
            for (int i = 0; i < Math.Min(fallbackMenus.Count, 16); i++) menus.Add(fallbackMenus[i]);
        }
        if (buttons.Count == 0) {
            var fallbackButtons = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ClassNameProperty, "ChromeNodeCaptionButton"));
            for (int i = 0; i < Math.Min(fallbackButtons.Count, 12); i++) buttons.Add(fallbackButtons[i]);
        }

        double left = host.Left, top = 0, bottom = 0; bool menuFound = false;
        for (int i = 0; i < menus.Count; i++) {
            try {
                var info = menus[i].Current; var r = info.BoundingRectangle;
                if (info.IsOffscreen || !IsFiniteRect(r) || r.Top < host.Top || r.Top > host.Top + maxTopOffset || r.Height > maxMenuHeight || r.Width > host.Width / 2) continue;
                left = Math.Max(left, r.Right); top = r.Top; bottom = r.Bottom; menuFound = true; break;
            } catch (ElementNotAvailableException) { }
        }
        if (!menuFound) return null;
        double right = host.Right; int captions = 0;
        for (int i = 0; i < buttons.Count; i++) {
            try {
                var info = buttons[i].Current; var r = info.BoundingRectangle;
                if (info.IsOffscreen || !IsFiniteRect(r) || r.Top < host.Top || r.Top > bottom || r.Bottom > host.Top + maxBottomOffset || r.Left < left) continue;
                right = Math.Min(right, r.Left); top = Math.Min(top, r.Top); bottom = Math.Max(bottom, r.Bottom); captions++;
            } catch (ElementNotAvailableException) { }
        }
        if (captions < 2) return null;
        double padding = Math.Max(6 * scale, (bottom - top) / 6);
        left += padding; right -= padding;
        if (!IsFinite(left) || !IsFinite(right) || !IsFinite(top) || !IsFinite(bottom)) return null;
        if (right - left < minSlotWidth || bottom - top < minSlotHeight || bottom - top > maxSlotHeight) return null;
        double rx = Math.Ceiling(left), ry = Math.Ceiling(top);
        double rw = Math.Floor(right) - rx, rh = Math.Floor(bottom) - ry;
        if (rw < minSlotWidth || rh < minSlotHeight) return null;
        return new { x = rx, y = ry, width = rw, height = rh };
    }

    // Only control classes and bounds are inspected. Never read input Value/Name.
    private static object ReadComposer(AutomationElement root) {
        var cache = new CacheRequest();
        cache.Add(AutomationElement.IsOffscreenProperty);
        cache.Add(AutomationElement.IsKeyboardFocusableProperty);
        cache.Add(AutomationElement.ClassNameProperty);
        cache.Add(AutomationElement.BoundingRectangleProperty);
        AutomationElementCollection edits;
        using (cache.Activate()) {
            edits = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Edit));
        }
        object result = null; int matches = 0;
        for (int i = 0; i < Math.Min(edits.Count, 64); i++) {
            try {
                var edit = edits[i]; var current = edit.Cached;
                if (current.IsOffscreen || !current.IsKeyboardFocusable || !(" " + current.ClassName + " ").Contains(" ProseMirror ")) continue;
                var rect = current.BoundingRectangle;
                var parent = TreeWalker.ControlViewWalker.GetParent(edit);
                if (parent == null) continue;
                var candidate = parent.Current.BoundingRectangle;
                bool threadComposer = false;
                for (int depth = 0; depth < 6 && parent != null; depth++, parent = TreeWalker.ControlViewWalker.GetParent(parent)) {
                    if ((parent.Current.ClassName ?? "").Contains("thread-scroll-container")) { threadComposer = true; break; }
                }
                // Chromium may expose an editor's unclipped bounds beyond its container.
                // The composer container includes the toolbar and is the exclusion area.
                if (!threadComposer || !IsFiniteRect(candidate) || candidate.Width < 200 || candidate.Height < 20 || !IsFiniteRect(rect) || !candidate.IntersectsWith(rect)) continue;
                matches++;
                result = new { x = candidate.X, y = candidate.Y, width = candidate.Width, height = candidate.Height };
            } catch (ElementNotAvailableException) { }
        }
        return matches == 1 ? result : null;
    }
}
