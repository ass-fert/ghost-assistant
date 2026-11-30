using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Threading;
using System.Windows.Forms;

namespace Ghost.Desktop
{
    /// <summary>
    /// 桌面壳入口：单实例、托盘常驻，把 Node 服务端当成本地子进程托管。
    /// 真正的业务都在 app/server/desktop.mjs 里，这里只做进程与窗口管理。
    /// </summary>
    internal static class Program
    {
        internal const string MutexName = @"Global\GhostAssistant.Desktop";
        internal const string ShowEventName = @"Global\GhostAssistant.Desktop.Show";
        internal const string QuitEventName = @"Global\GhostAssistant.Desktop.Quit";

        private static Mutex _instanceMutex;

        [STAThread]
        private static int Main(string[] args)
        {
            if (HasArg(args, "--quit"))
            {
                SignalNamedEvent(QuitEventName);
                return 0;
            }

            if (HasArg(args, "--check"))
            {
                return RunSelfCheck();
            }

            bool createdNew;
            _instanceMutex = new Mutex(true, MutexName, out createdNew);
            if (!createdNew)
            {
                // 第二个实例：让已经在跑的那个把窗口叫到前台，自己直接退出
                SignalNamedEvent(ShowEventName);
                return 0;
            }

            bool startHidden = HasArg(args, "--tray") || HasArg(args, "--minimized");

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            try
            {
                using (var form = new MainForm(startHidden))
                {
                    Application.Run(form);
                }
            }
            catch (Exception error)
            {
                ReportFatal(error);
                return 1;
            }
            finally
            {
                GC.KeepAlive(_instanceMutex);
            }

            return 0;
        }

        private static bool HasArg(string[] args, string name)
        {
            foreach (string arg in args)
            {
                if (string.Equals(arg, name, StringComparison.OrdinalIgnoreCase)) return true;
            }
            return false;
        }

        private static void SignalNamedEvent(string name)
        {
            try
            {
                using (var handle = EventWaitHandle.OpenExisting(name))
                {
                    handle.Set();
                }
            }
            catch (WaitHandleCannotBeOpenedException)
            {
                // 没有实例在跑：忽略即可
            }
            catch (UnauthorizedAccessException)
            {
            }
        }

        /// <summary>
        /// 自动化冒烟：有 Windows 服务时只验证服务是否就绪；没有服务时临时起一套、等就绪、优雅退出。
        /// 用退出码汇报结果，CI 与安装后自检都可用。
        /// </summary>
        private static int RunSelfCheck()
        {
            string root = AppDomain.CurrentDomain.BaseDirectory;
            try
            {
                if (ServiceControl.Exists())
                {
                    DesktopConfig serviceConfig = DesktopConfig.LoadExisting(DesktopConfig.ServiceBaseDir);
                    if (serviceConfig == null) throw new InvalidOperationException("服务已安装但配置文件不存在：" + DesktopConfig.ServiceBaseDir);
                    if (!ServiceControl.IsRunning()) throw new InvalidOperationException("Windows 服务未运行（sc start " + ServiceControl.Name + "）");
                    if (!ServerHost.WaitUntilReady(serviceConfig, 30000)) throw new TimeoutException("系统服务端口在 30 秒内没有就绪");
                    return 0;
                }

                var config = DesktopConfig.LoadOrCreate(DesktopConfig.UserBaseDir, root);
                using (var host = new ServerHost(root, config))
                {
                    host.StartWithRetry();
                    return 0;
                }
            }
            catch (Exception error)
            {
                try
                {
                    string logDir = Path.Combine(DesktopConfig.UserBaseDir, "logs");
                    Directory.CreateDirectory(logDir);
                    File.AppendAllText(
                        Path.Combine(logDir, "selfcheck.log"),
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + error + Environment.NewLine);
                }
                catch
                {
                }
                return 1;
            }
        }

        private static void ReportFatal(Exception error)
        {
            try
            {
                string logDir = Path.Combine(DesktopConfig.UserBaseDir, "logs");
                Directory.CreateDirectory(logDir);
                File.AppendAllText(Path.Combine(logDir, "fatal.log"), DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + error + Environment.NewLine);
            }
            catch
            {
            }
            MessageBox.Show(
                "启动失败：" + error.Message + Environment.NewLine + Environment.NewLine +
                "详细日志：" + Path.Combine(DesktopConfig.UserBaseDir, "logs"),
                "幽灵 · AI 管家",
                MessageBoxButtons.OK,
                MessageBoxIcon.Error);
        }
    }
}
