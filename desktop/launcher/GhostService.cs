using System;
using System.IO;
using System.ServiceProcess;
using System.Threading;

namespace Ghost.Desktop
{
    /// <summary>
    /// Windows 服务：开机即跑，不依赖用户登录。
    /// 只做一件事——以 LocalSystem 托管 app/server/desktop.mjs，数据在 %PROGRAMDATA%\GhostAssistant。
    /// 托盘程序（GhostAssistant.exe）只负责界面与托盘，服务运行时不会再自己起 Node。
    /// 看门狗每 30 秒检查一次 Node 是否还活着，崩了就重新拉起（服务本身不需要跟着退）。
    /// </summary>
    internal sealed class GhostAssistantService : ServiceBase
    {
        private readonly object _sync = new object();
        private ServerHost _host;
        private Timer _watchdog;
        private bool _stopping;

        public GhostAssistantService()
        {
            ServiceName = ServiceControl.Name;
            CanStop = true;
            CanShutdown = true;
            CanPauseAndContinue = false;
            AutoLog = true;
        }

        protected override void OnStart(string[] args)
        {
            try
            {
                lock (_sync)
                {
                    string installDir = AppDomain.CurrentDomain.BaseDirectory;
                    DesktopConfig config = DesktopConfig.LoadOrCreate(DesktopConfig.ServiceBaseDir, installDir);
                    _host = new ServerHost(installDir, config);
                    // SCM 默认 30 秒判超时；正常一两秒就绪，失败时 ControlService 会按恢复策略重试
                    _host.StartWithRetry(25000);
                    _watchdog = new Timer(WatchdogTick, null, 30000, 30000);
                }
            }
            catch (Exception error)
            {
                WriteBootError(error);
                throw;
            }
        }

        protected override void OnStop()
        {
            lock (_sync)
            {
                _stopping = true;
                if (_watchdog != null)
                {
                    _watchdog.Dispose();
                    _watchdog = null;
                }
                StopHost();
            }
        }

        protected override void OnShutdown()
        {
            OnStop();
            base.OnShutdown();
        }

        private void WatchdogTick(object state)
        {
            lock (_sync)
            {
                if (_stopping || _host == null) return;
                if (_host.IsRunning) return;
                try
                {
                    WriteBootError(new InvalidOperationException("Node 进程不在运行，看门狗重新拉起"));
                    _host.StartWithRetry(25000);
                }
                catch (Exception error)
                {
                    WriteBootError(error);
                }
            }
        }

        private void StopHost()
        {
            if (_host == null) return;
            try
            {
                _host.Stop();
            }
            catch
            {
            }
            finally
            {
                _host = null;
            }
        }

        private static void WriteBootError(Exception error)
        {
            try
            {
                string dir = Path.Combine(DesktopConfig.ServiceBaseDir, "logs");
                Directory.CreateDirectory(dir);
                File.AppendAllText(
                    Path.Combine(dir, "service.log"),
                    DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + error.Message + Environment.NewLine);
            }
            catch
            {
            }
        }
    }

    internal static class ServiceProgram
    {
        /// <summary>
        /// 服务进程入口。
        /// 由 SCM 启动（无交互）→ 进入服务循环；
        /// 手动双击/命令行（有交互）→ 控制台调试模式：起一遍、等就绪、优雅退出，用退出码汇报。
        /// </summary>
        private static int Main(string[] args)
        {
            if (!Environment.UserInteractive)
            {
                ServiceBase.Run(new GhostAssistantService());
                return 0;
            }

            try
            {
                string installDir = AppDomain.CurrentDomain.BaseDirectory;
                DesktopConfig config = DesktopConfig.LoadOrCreate(DesktopConfig.ServiceBaseDir, installDir);
                using (var host = new ServerHost(installDir, config))
                {
                    host.StartWithRetry(60000);
                }
                return 0;
            }
            catch (Exception error)
            {
                try
                {
                    string dir = Path.Combine(DesktopConfig.ServiceBaseDir, "logs");
                    Directory.CreateDirectory(dir);
                    File.AppendAllText(
                        Path.Combine(dir, "service.log"),
                        DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " 控制台自检失败：" + error + Environment.NewLine);
                }
                catch
                {
                }
                return 1;
            }
        }
    }
}
