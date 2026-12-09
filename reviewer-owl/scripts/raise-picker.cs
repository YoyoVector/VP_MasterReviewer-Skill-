using System;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed class ReviewerOwlPicker : IDisposable {
    private delegate bool EnumWindow(IntPtr window, IntPtr state);
    private readonly string title;
    private readonly uint processId;
    private readonly Timer timer;
    private int raised;

    [DllImport("kernel32.dll")]
    private static extern uint GetCurrentProcessId();

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindow callback, IntPtr state);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr window);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr window, StringBuilder title, int capacity);

    [DllImport("user32.dll")]
    private static extern bool SetWindowPos(IntPtr window, IntPtr insertAfter, int x, int y, int width, int height, uint flags);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    public ReviewerOwlPicker(string title) {
        this.title = title;
        processId = GetCurrentProcessId();
        timer = new Timer(BringForward, null, Timeout.Infinite, Timeout.Infinite);
        timer.Change(50, 50);
    }

    private void BringForward(object state) {
        if (Volatile.Read(ref raised) != 0) return;
        var picker = IntPtr.Zero;
        EnumWindows((window, unused) => {
            uint windowProcess;
            GetWindowThreadProcessId(window, out windowProcess);
            if (windowProcess != processId || !IsWindowVisible(window)) return true;
            var current = new StringBuilder(title.Length + 2);
            GetWindowText(window, current, current.Capacity);
            if (!String.Equals(current.ToString(), title, StringComparison.Ordinal)) return true;
            picker = window;
            return false;
        }, IntPtr.Zero);

        if (picker == IntPtr.Zero || Interlocked.Exchange(ref raised, 1) != 0) return;
        var topmost = new IntPtr(-1);
        const uint keepPositionAndSize = 0x0001 | 0x0002;
        if (SetWindowPos(picker, topmost, 0, 0, 0, 0, keepPositionAndSize)) {
            SetForegroundWindow(picker);
        } else {
            Volatile.Write(ref raised, 0);
        }
    }

    public void Dispose() { timer.Dispose(); }
}
