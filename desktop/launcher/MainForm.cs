using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace Ghost.Desktop
{
    /// <summary>
    /// 主窗口与托盘：界面用 WebView2 承载本机页面；WebView2 不可用时退回 Edge 应用窗口。
    ///
    /// 两种运行形态：
    ///   - 装了 Windows 服务：托盘只是界面客户端，连 127.0.0.1 上的系统服务，退出托盘不影响服务；
    ///   - 没装服务（便携/开发）：托盘自己托管 node 子进程，退出即停。
    /// 关窗都只隐藏到托盘，平板还连着服务。
    /// </summary>
    internal sealed class MainForm : Form
    {
        private readonly ServerHost _host;
        private readonly DesktopConfig _config;
        private readonly bool _serviceMode;
        private readonly bool _startHidden;
        private readonly Icon _appIcon;
        private readonly EventWaitHandle _showEvent;
        private readonly EventWaitHandle _quitEvent;

        private WebView2 _webView;
        private Label _status;
        private NotifyIcon _tray;
        private ToolStripMenuItem _lanItem;
        private string _url;
        private bool _exiting;
        private bool _restarting;
        private bool _browserFallback;

        public MainForm(bool startHidden)
        {
            string installDir = AppDomain.CurrentDomain.BaseDirectory;
            _serviceMode = ServiceControl.Exists();
            _config = LoadConfig(installDir);
            _host = new ServerHost(installDir, _config);
            _startHidden = startHidden;
            _appIcon = LoadAppIcon();

            Text = "幽灵 · AI 管家";
            Icon = _appIcon;
            BackColor = Color.FromArgb(246, 244, 251);
            StartPosition = FormStartPosition.CenterScreen;
            AutoScaleMode = AutoScaleMode.Dpi;
            MinimumSize = new Size(900, 620);

            // 设计尺寸是 1280x800（平板横屏），窗口按系统 DPI 换算成物理像素，
            // 这样 200% 缩放下网页拿到的 CSS 视口仍是 1280 宽，而不是缩水的 640。
            float scale = 1f;
            try
            {
                using (Graphics screenDc = Graphics.FromHwnd(IntPtr.Zero))
                {
                    scale = screenDc.DpiX / 96f;
                }
            }
            catch
            {
                scale = 1f;
            }
            if (scale < 1f) scale = 1f;

            Rectangle area = Screen.PrimaryScreen.WorkingArea;
            int width = Math.Min((int)(1280 * scale), area.Width - (int)(80 * scale));
            int height = Math.Min((int)(800 * scale), area.Height - (int)(70 * scale));
            Size = new Size(Math.Max((int)(960 * scale), width), Math.Max((int)(600 * scale), height));
            Log("[launcher] 窗口 scale=" + scale + " size=" + Size + " screen=" + area + " service=" + _serviceMode);

            _status = new Label();
            _status.Text = _serviceMode ? "正在连接系统服务…" : "正在启动本机服务…";
            _status.Dock = DockStyle.Fill;
            _status.TextAlign = ContentAlignment.MiddleCenter;
            _status.Font = new Font("Microsoft YaHei UI", 11f, FontStyle.Regular, GraphicsUnit.Point);
            _status.ForeColor = Color.FromArgb(90, 78, 128);
            _status.BackColor = Color.FromArgb(246, 244, 251);
            Controls.Add(_status);

            BuildTray();

            _showEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.ShowEventName);
            _quitEvent = new EventWaitHandle(false, EventResetMode.AutoReset, Program.QuitEventName);

            var showThread = new Thread(delegate()
            {
                while (true)
                {
                    _showEvent.WaitOne();
                    if (_exiting) return;
                    try { BeginInvoke(new Action(ShowMainWindow)); }
                    catch (InvalidOperationException) { return; }
                }
            });
            showThread.IsBackground = true;
            showThread.Name = "ghost-show-window";
            showThread.Start();

            var quitThread = new Thread(delegate()
            {
                while (true)
                {
                    _quitEvent.WaitOne();
                    if (_exiting) return;
                    try { BeginInvoke(new Action(ExitApp)); }
                    catch (InvalidOperationException) { return; }
                }
            });
            quitThread.IsBackground = true;
            quitThread.Name = "ghost-quit";
            quitThread.Start();

            Shown += delegate { OnWindowShown(); };
            FormClosing += OnFormClosing;
            FormClosed += delegate { Log("[launcher] 窗口已关闭"); };
        }

        /// <summary>
        /// 服务模式读 ProgramData 里服务生成的配置；服务配置缺失时退回当前用户的独立配置，
        /// 避免「服务装了但配置没写出来」时托盘整个打不开。
        /// </summary>
        private DesktopConfig LoadConfig(string installDir)
        {
            if (_serviceMode)
            {
                DesktopConfig serviceConfig = DesktopConfig.LoadExisting(DesktopConfig.ServiceBaseDir);
                if (serviceConfig != null) return serviceConfig;
                Log("[launcher] 找不到服务配置，退回独立模式");
            }
            return DesktopConfig.LoadOrCreate(DesktopConfig.UserBaseDir, installDir);
        }

        private bool OwnsServer
        {
            get { return !_serviceMode; }
        }

        private static Icon LoadAppIcon()
        {
            try
            {
                Icon icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
                if (icon != null) return icon;
            }
            catch
            {
            }
            return SystemIcons.Application;
        }

        private void BuildTray()
        {
            _tray = new NotifyIcon();
            _tray.Icon = _appIcon;
            _tray.Text = "幽灵 · AI 管家";
            _tray.Visible = true;
            _tray.DoubleClick += delegate { ShowMainWindow(); };

            var menu = new ContextMenuStrip();
            var header = new ToolStripMenuItem(_serviceMode ? "幽灵 · AI 管家 · 系统服务" : "幽灵 · AI 管家 · 桌面版");
            header.Enabled = false;
            menu.Items.Add(header);

            _lanItem = new ToolStripMenuItem("平板连接：启动中…");
            _lanItem.Click += delegate { CopyText(_host.LanUrl, "已复制平板连接地址"); };
            menu.Items.Add(_lanItem);
            menu.Items.Add(new ToolStripSeparator());

            menu.Items.Add(Item("打开界面", delegate { ShowMainWindow(); }));
            menu.Items.Add(Item("打开管理后台", delegate { OpenExternal(_host.AdminUrl); }));
            menu.Items.Add(Item("复制后台密码", delegate
            {
                CopyText(_config.AdminPassword, "后台密码已复制（管理后台登录用）");
            }));
            menu.Items.Add(Item("复制接入令牌", delegate
            {
                CopyText(_config.Token, "接入令牌已复制（平板手动连接时填）");
            }));
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(Item("打开数据目录", delegate { OpenFolder(_config.DataDir); }));
            menu.Items.Add(Item("查看日志", delegate { OpenLog(); }));
            if (_serviceMode)
            {
                menu.Items.Add(Item("重启系统服务", delegate { RestartService(); }));
                menu.Items.Add(Item("打开服务管理器", delegate { ServiceControl.OpenManager(); }));
            }
            else
            {
                menu.Items.Add(Item("重启本机服务", delegate { RestartService(); }));
            }
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(Item(_serviceMode ? "退出界面（服务继续运行）" : "退出", delegate { ExitApp(); }));

            _tray.ContextMenuStrip = menu;
        }

        private ToolStripMenuItem Item(string text, EventHandler handler)
        {
            var item = new ToolStripMenuItem(text);
            item.Click += handler;
            return item;
        }

        private void OnWindowShown()
        {
            if (_startHidden)
            {
                Hide();
                ShowBalloon("已在后台运行", "双击托盘图标打开界面，右键可退出。");
            }
            StartServerAsync();
        }

        private void StartServerAsync()
        {
            _status.Text = _serviceMode ? "正在连接系统服务…" : "正在启动本机服务…";
            _status.Visible = true;
            Task.Run(delegate()
            {
                try
                {
                    if (_serviceMode) EnsureServiceReady();
                    else _host.StartWithRetry();
                    try { BeginInvoke(new Action(OnServerReady)); }
                    catch (InvalidOperationException) { }
                }
                catch (Exception error)
                {
                    try { BeginInvoke(new Action<Exception>(OnServerFailed), error); }
                    catch (InvalidOperationException) { }
                }
            });
        }

        /// <summary>服务模式：没在跑就拉起来（需要权限时给提示），然后等端口就绪。</summary>
        private void EnsureServiceReady()
        {
            if (!ServiceControl.IsRunning())
            {
                string startError;
                if (!ServiceControl.TryStart(out startError))
                {
                    throw new InvalidOperationException(
                        "Windows 服务 GhostAssistant 没有运行，自动启动也失败了：" + startError +
                        Environment.NewLine + Environment.NewLine +
                        "请在托盘菜单「打开服务管理器」里手动启动，或用管理员身份运行：sc start GhostAssistant");
                }
            }
            if (!ServerHost.WaitUntilReady(_config, 60000))
            {
                throw new TimeoutException(
                    "系统服务已启动，但本机端口在 60 秒内没有就绪（界面 " + _config.WebPort +
                    " / 健康检查 " + _config.AdminPort + "）。请查看日志。");
            }
        }

        private void OnServerReady()
        {
            _url = _host.Url;
            _lanItem.Text = "平板连接：" + _host.LanUrl;
            Log("[launcher] 就绪 " + _url + " / " + _host.LanUrl);
            InitWebView();
        }

        private void OnServerFailed(Exception error)
        {
            Log("[launcher] 启动失败 " + error.Message);
            _status.Text = _serviceMode ? "系统服务未就绪" : "本机服务启动失败";
            _status.Visible = true;
            ShowBalloon(_serviceMode ? "系统服务未就绪" : "本机服务启动失败", "右键托盘图标查看日志或打开服务管理器。");
            MessageBox.Show(
                this,
                (_serviceMode ? "系统服务未就绪：" : "本机服务启动失败：") + Environment.NewLine + Environment.NewLine +
                error.Message + Environment.NewLine + Environment.NewLine +
                "日志目录：" + _config.LogDir + Environment.NewLine +
                (_serviceMode ? "托盘菜单 →「打开服务管理器」可查看/启动 GhostAssistant 服务。" : "可右键托盘图标 →「重启本机服务」重试。"),
                "幽灵 · AI 管家",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }

        /// <summary>创建 WebView2 并导航；任何一步失败都退回 Edge/默认浏览器，服务本身不受影响。</summary>
        private async void InitWebView()
        {
            if (_browserFallback) return;
            try
            {
                string userDataDir = Path.Combine(DesktopConfig.UserBaseDir, "WebView2");
                Directory.CreateDirectory(userDataDir);

                _webView = new WebView2();
                _webView.Dock = DockStyle.Fill;
                _webView.DefaultBackgroundColor = Color.FromArgb(246, 244, 251);
                Controls.Add(_webView);
                _webView.BringToFront();

                CoreWebView2Environment environment =
                    await CoreWebView2Environment.CreateAsync(null, userDataDir, null);
                await _webView.EnsureCoreWebView2Async(environment);

                CoreWebView2 core = _webView.CoreWebView2;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = true;
                core.Settings.IsZoomControlEnabled = false;
                core.NewWindowRequested += delegate(object sender, CoreWebView2NewWindowRequestedEventArgs args)
                {
                    args.Handled = true;
                    OpenExternal(args.Uri);
                };
                core.NavigationCompleted += delegate(object sender, CoreWebView2NavigationCompletedEventArgs args)
                {
                    if (args.IsSuccess)
                    {
                        _status.Visible = false;
                    }
                    else
                    {
                        Log("[launcher] 页面加载失败 " + args.WebErrorStatus);
                        ShowBalloon("页面加载失败", "已尝试用外部浏览器打开。");
                        FallbackToBrowser();
                    }
                };

                _webView.Source = new Uri(_url);
                Log("[launcher] WebView2 打开 " + _url);
            }
            catch (Exception error)
            {
                Log("[launcher] WebView2 不可用：" + error.Message);
                FallbackToBrowser();
            }
        }

        private void FallbackToBrowser()
        {
            if (_browserFallback) return;
            _browserFallback = true;

            string edge = FindEdge();
            bool opened = false;
            try
            {
                if (edge != null)
                {
                    Process.Start(new ProcessStartInfo(edge, "--app=" + _url + " --window-size=1280,800"));
                    opened = true;
                }
            }
            catch
            {
                opened = false;
            }
            if (!opened)
            {
                try
                {
                    Process.Start(_url);
                    opened = true;
                }
                catch
                {
                }
            }

            if (opened)
            {
                _status.Visible = false;
                Hide();
                ShowBalloon("已用浏览器打开界面", "服务仍在运行；右键托盘图标可打开管理后台或退出。");
            }
            else
            {
                _status.Text = "无法打开界面，请右键托盘图标 →「打开界面」或手动访问 " + _url;
            }
        }

        private static string FindEdge()
        {
            string[] candidates = new string[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Microsoft", "Edge", "Application", "msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "Edge", "Application", "msedge.exe"),
            };
            foreach (string candidate in candidates)
            {
                if (File.Exists(candidate)) return candidate;
            }
            return null;
        }

        private void ShowMainWindow()
        {
            if (_exiting) return;
            if (_browserFallback)
            {
                OpenExternal(_url ?? _host.Url);
                return;
            }
            if (!Visible) Show();
            ShowInTaskbar = true;
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            BringToFront();
        }

        private void RestartService()
        {
            if (_restarting) return;
            _restarting = true;
            ShowBalloon("正在重启服务", "稍后界面会自动刷新。");
            Task.Run(delegate()
            {
                string error = null;
                try
                {
                    if (_serviceMode)
                    {
                        string stopError;
                        if (!ServiceControl.TryStop(out stopError))
                        {
                            throw new InvalidOperationException("停止系统服务失败：" + stopError + "（需要管理员权限）");
                        }
                        string startError;
                        if (!ServiceControl.TryStart(out startError))
                        {
                            throw new InvalidOperationException("启动系统服务失败：" + startError + "（需要管理员权限）");
                        }
                        if (!ServerHost.WaitUntilReady(_config, 60000))
                        {
                            throw new TimeoutException("系统服务重启后本机端口未就绪");
                        }
                    }
                    else
                    {
                        _host.Stop();
                        _host.StartWithRetry();
                    }
                }
                catch (Exception failure)
                {
                    error = failure.Message;
                }
                finally
                {
                    _restarting = false;
                }
                try { BeginInvoke(new Action<string>(OnRestarted), error); }
                catch (InvalidOperationException) { }
            });
        }

        private void OnRestarted(string error)
        {
            if (error != null)
            {
                OnServerFailed(new InvalidOperationException(error));
                return;
            }
            _url = _host.Url;
            _lanItem.Text = "平板连接：" + _host.LanUrl;
            if (_webView != null)
            {
                if (_webView.Source == null || _webView.Source.ToString() != _url)
                {
                    _webView.Source = new Uri(_url);
                }
                else
                {
                    _webView.Reload();
                }
            }
            ShowBalloon("服务已重启", _url);
        }

        private void ExitApp()
        {
            if (_exiting) return;
            _exiting = true;
            Log("[launcher] 退出");
            if (OwnsServer)
            {
                try { _host.Stop(); } catch { }
            }
            _tray.Visible = false;
            _tray.Dispose();
            Close();
            Application.Exit();
        }

        private void OnFormClosing(object sender, FormClosingEventArgs e)
        {
            if (_exiting) return;
            if (e.CloseReason == CloseReason.WindowsShutDown || e.CloseReason == CloseReason.TaskManagerClosing)
            {
                _exiting = true;
                Log("[launcher] 系统关闭/结束任务，退出");
                if (OwnsServer)
                {
                    try { _host.Stop(); } catch { }
                }
                return;
            }
            e.Cancel = true;
            Hide();
            Log("[launcher] 窗口关闭 → 隐藏到托盘，服务继续运行");
            ShowBalloon("仍在后台运行", "平板还连着本机服务；右键托盘图标可退出。");
        }

        private void CopyText(string text, string message)
        {
            try
            {
                Clipboard.SetText(text ?? string.Empty);
                ShowBalloon("已复制", message);
            }
            catch
            {
                MessageBox.Show(this, text, "幽灵 · AI 管家", MessageBoxButtons.OK, MessageBoxIcon.Information);
            }
        }

        private void OpenExternal(string url)
        {
            if (string.IsNullOrEmpty(url)) return;
            try
            {
                Process.Start(url);
            }
            catch (Exception error)
            {
                MessageBox.Show(this, "打不开链接：" + url + Environment.NewLine + error.Message, "幽灵 · AI 管家");
            }
        }

        private void OpenFolder(string path)
        {
            try
            {
                Directory.CreateDirectory(path);
                Process.Start("explorer.exe", "\"" + path + "\"");
            }
            catch (Exception error)
            {
                MessageBox.Show(this, error.Message, "幽灵 · AI 管家");
            }
        }

        private void OpenLog()
        {
            try
            {
                string path = _serviceMode ? LatestServiceLog() : _host.LogPath;
                if (File.Exists(path))
                {
                    Process.Start("notepad.exe", "\"" + path + "\"");
                }
                else
                {
                    OpenFolder(_config.LogDir);
                }
            }
            catch (Exception error)
            {
                MessageBox.Show(this, error.Message, "幽灵 · AI 管家");
            }
        }

        private string LatestServiceLog()
        {
            try
            {
                FileInfo latest = null;
                foreach (FileInfo file in new DirectoryInfo(_config.LogDir).GetFiles("desktop-*.log"))
                {
                    if (latest == null || file.LastWriteTime > latest.LastWriteTime) latest = file;
                }
                if (latest != null) return latest.FullName;
            }
            catch
            {
            }
            return Path.Combine(_config.LogDir, "service.log");
        }

        private void ShowBalloon(string title, string text)
        {
            try
            {
                if (_tray != null && _tray.Visible)
                {
                    _tray.ShowBalloonTip(2600, title, text, ToolTipIcon.Info);
                }
            }
            catch
            {
            }
        }

        /// <summary>
        /// 托盘自己的日志固定写用户目录：服务模式下 ProgramData 对普通用户只读，
        /// 不能因为写日志失败把界面拖下水。
        /// </summary>
        private void Log(string message)
        {
            try
            {
                string dir = Path.Combine(DesktopConfig.UserBaseDir, "logs");
                Directory.CreateDirectory(dir);
                string path = Path.Combine(dir, "launcher.log");
                using (var stream = new FileStream(path, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
                using (var writer = new StreamWriter(stream, new UTF8Encoding(false)))
                {
                    writer.WriteLine("[" + DateTime.Now.ToString("HH:mm:ss") + "] " + message);
                }
            }
            catch
            {
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                if (_webView != null)
                {
                    try { _webView.Dispose(); } catch { }
                    _webView = null;
                }
                if (_tray != null)
                {
                    try { _tray.Visible = false; _tray.Dispose(); } catch { }
                    _tray = null;
                }
                if (_showEvent != null) _showEvent.Close();
                if (_quitEvent != null) _quitEvent.Close();
                if (_host != null) _host.Dispose();
                if (_appIcon != null) _appIcon.Dispose();
            }
            base.Dispose(disposing);
        }
    }
}
