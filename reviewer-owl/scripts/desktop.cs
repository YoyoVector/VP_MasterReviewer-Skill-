using System;
using System.ComponentModel;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

public static class ReviewerOwlDesktop
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr LoadLibrary(string fileName);

    [DllImport("user32.dll")]
    private static extern bool ShowWindow(IntPtr window, int command);

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    public static void Run(string url, string workspace, string profileDirectory, string loader)
    {
        var page = new Uri(url, UriKind.Absolute);
        if (page.Scheme != Uri.UriSchemeHttp || page.Host != "127.0.0.1" || page.PathAndQuery != "/" || page.UserInfo.Length != 0)
            throw new ArgumentException("Reviewer Owl requires its local launcher address.");
        if (LoadLibrary(loader) == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error());

        Application.EnableVisualStyles();
        var workArea = Screen.FromPoint(Cursor.Position).WorkingArea;
        using (var window = new Form())
        using (var webView = new WebView2())
        {
            window.Text = "Reviewer Owl";
            window.Size = new Size(Math.Min(1192, workArea.Width), Math.Min(970, workArea.Height));
            window.MinimumSize = new Size(530, 540);
            window.StartPosition = FormStartPosition.CenterScreen;
            window.BackColor = Color.FromArgb(247, 245, 242);
            webView.Dock = DockStyle.Fill;
            webView.DefaultBackgroundColor = window.BackColor;
            window.Controls.Add(webView);
            Exception initializationError = null;

            window.Shown += async (sender, args) =>
            {
                try
                {
                    var environment = await CoreWebView2Environment.CreateAsync(null, profileDirectory);
                    await webView.EnsureCoreWebView2Async(environment);
                    var core = webView.CoreWebView2;
                    core.Settings.AreHostObjectsAllowed = false;
                    core.Settings.AreDevToolsEnabled = false;
                    core.NavigationStarting += (source, navigation) => navigation.Cancel = navigation.Uri != page.AbsoluteUri;
                    core.NewWindowRequested += (source, navigation) => navigation.Handled = true;
                    core.PermissionRequested += (source, permission) => permission.State = CoreWebView2PermissionState.Deny;
                    core.WebMessageReceived += (source, message) =>
                    {
                        if (message.Source != page.AbsoluteUri) return;
                        ReceiveMessage(window, webView, core, message, workspace);
                    };
                    core.Navigate(page.AbsoluteUri);
                    // The hidden launcher can supply SW_HIDE for the first show call.
                    const int restoreWindow = 9;
                    ShowWindow(window.Handle, restoreWindow);
                    window.Activate();
                }
                catch (Exception error)
                {
                    initializationError = error;
                    if (!window.IsDisposed) window.Close();
                }
            };

            Application.Run(window);
            if (initializationError != null) throw initializationError;
        }
    }

    private static void ReceiveMessage(Form window, WebView2 webView, CoreWebView2 core, CoreWebView2WebMessageReceivedEventArgs message, string workspace)
    {
        string command;
        try { command = message.TryGetWebMessageAsString(); }
        catch (ArgumentException) { return; }
        if (String.IsNullOrEmpty(command)) return;
        var parts = command.Split(':');
        if (parts.Length != 2) return;
        if (parts[0] == "theme" && (parts[1] == "light" || parts[1] == "dark"))
        {
            var dark = parts[1] == "dark";
            window.BackColor = dark ? Color.FromArgb(16, 23, 34) : Color.FromArgb(247, 245, 242);
            webView.DefaultBackgroundColor = window.BackColor;
            var caption = dark ? ColorTranslator.ToWin32(window.BackColor) : -1;
            var text = dark ? ColorTranslator.ToWin32(Color.FromArgb(243, 234, 220)) : -1;
            const int captionColor = 35;
            const int textColor = 36;
            DwmSetWindowAttribute(window.Handle, captionColor, ref caption, sizeof(int));
            DwmSetWindowAttribute(window.Handle, textColor, ref text, sizeof(int));
            return;
        }
        if (parts[0] == "save")
        {
            var id = parts[1];
            if (Regex.IsMatch(id, @"^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-[0-9a-f]{8}$"))
                window.BeginInvoke((Action)(() => SaveReport(window, core, workspace, id)));
            return;
        }
        var role = parts[1];
        if (role != "targets" && role != "references") return;

        string[] paths;
        switch (parts[0])
        {
            case "browse":
                // Showing WinForms dialogs directly inside a WebView2 event can block its message loop.
                window.BeginInvoke((Action)(() => Browse(window, core, role)));
                return;
            case "drop":
                paths = message.AdditionalObjects.Select(ReadPath).Where(path => !String.IsNullOrEmpty(path)).ToArray();
                Send(core, "drop", role, paths);
                return;
        }
    }

    private static string ReadPath(object item)
    {
        var dropped = item as CoreWebView2File;
        if (dropped != null) return dropped.Path;
        var file = item as FileInfo;
        return file == null ? null : file.FullName;
    }

    private static void Browse(Form window, CoreWebView2 core, string role)
    {
        using (var picker = new OpenFileDialog())
        {
            picker.Title = role == "targets" ? "選擇受審文件" : "選擇參考資料";
            picker.Multiselect = true;
            picker.CheckFileExists = true;
            window.Activate();
            using (var foreground = new ReviewerOwlPicker(picker.Title))
            {
                var paths = picker.ShowDialog(window) == DialogResult.OK ? picker.FileNames : new string[0];
                Send(core, "browse", role, paths);
            }
        }
    }

    private static void Send(CoreWebView2 core, string action, string role, string[] paths)
    {
        core.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(new { action, role, paths }));
    }

    private static void SaveReport(Form window, CoreWebView2 core, string workspace, string id)
    {
        var report = Path.GetFullPath(Path.Combine(workspace, "Reviewer Owl Reports", id, "review.html"));
        string error = null;
        try
        {
            if (!File.Exists(report)) throw new FileNotFoundException();
            using (var picker = new SaveFileDialog())
            {
                picker.Title = "下載審查報告";
                picker.Filter = "HTML 報告 (*.html)|*.html";
                picker.DefaultExt = "html";
                picker.InitialDirectory = workspace;
                picker.FileName = "Reviewer-Owl-" + id + ".html";
                window.Activate();
                using (var foreground = new ReviewerOwlPicker(picker.Title))
                {
                    if (picker.ShowDialog(window) == DialogResult.OK)
                    {
                        var destination = picker.FileName;
                        var root = Path.GetPathRoot(destination);
                        if (root.StartsWith(@"\\", StringComparison.Ordinal) || new DriveInfo(root).DriveType == DriveType.Network)
                            error = "請將審查報告儲存在本機磁碟。";
                        else if (!String.Equals(report, destination, StringComparison.OrdinalIgnoreCase))
                            File.Copy(report, destination, true);
                    }
                }
            }
        }
        catch (IOException) { error = "請確認報告仍在工作區，且儲存位置可寫入。"; }
        catch (UnauthorizedAccessException) { error = "請選擇可寫入的本機資料夾。"; }
        core.PostWebMessageAsJson(new JavaScriptSerializer().Serialize(new { action = "save", id, error }));
    }
}
