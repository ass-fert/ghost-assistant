using System;
using System.Diagnostics;
using System.ServiceProcess;

namespace Ghost.Desktop
{
    /// <summary>
    /// Windows 服务 GhostAssistant 的查询与控制。
    /// 托盘程序只作为界面客户端：服务在跑就连上去，没跑就尝试拉起（需要权限时提示提权）。
    /// </summary>
    internal static class ServiceControl
    {
        public const string Name = "GhostAssistant";

        public static bool Exists()
        {
            try
            {
                using (var controller = new ServiceController(Name))
                {
                    ServiceControllerStatus ignored = controller.Status;
                    return true;
                }
            }
            catch (InvalidOperationException)
            {
                return false;
            }
            catch
            {
                return false;
            }
        }

        /// <summary>Running / Stopped / NotFound / Unknown（与 ServiceControllerStatus 名字一致）。</summary>
        public static string State()
        {
            try
            {
                using (var controller = new ServiceController(Name))
                {
                    return controller.Status.ToString();
                }
            }
            catch (InvalidOperationException)
            {
                return "NotFound";
            }
            catch
            {
                return "Unknown";
            }
        }

        public static bool IsRunning()
        {
            return State() == "Running";
        }

        public static bool TryStart(out string error)
        {
            error = null;
            try
            {
                using (var controller = new ServiceController(Name))
                {
                    controller.Refresh();
                    if (controller.Status != ServiceControllerStatus.Running)
                    {
                        controller.Start();
                        controller.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
                    }
                }
                return true;
            }
            catch (Exception failure)
            {
                error = failure.Message;
                return false;
            }
        }

        public static bool TryStop(out string error)
        {
            error = null;
            try
            {
                using (var controller = new ServiceController(Name))
                {
                    controller.Refresh();
                    if (controller.Status != ServiceControllerStatus.Stopped)
                    {
                        controller.Stop();
                        controller.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
                    }
                }
                return true;
            }
            catch (Exception failure)
            {
                error = failure.Message;
                return false;
            }
        }

        /// <summary>没有权限时走 UAC：sc start/stop 在提权进程里执行。</summary>
        public static void StartElevated()
        {
            RunElevated("sc.exe", "start " + Name);
        }

        public static void StopElevated()
        {
            RunElevated("sc.exe", "stop " + Name);
        }

        public static void OpenManager()
        {
            try
            {
                Process.Start("services.msc");
            }
            catch
            {
            }
        }

        private static void RunElevated(string file, string arguments)
        {
            try
            {
                var startInfo = new ProcessStartInfo(file, arguments);
                startInfo.UseShellExecute = true;
                startInfo.Verb = "runas";
                startInfo.WindowStyle = ProcessWindowStyle.Hidden;
                Process.Start(startInfo);
            }
            catch
            {
                // 用户取消 UAC 或无法提权：调用方会看到服务仍未运行
            }
        }
    }
}
