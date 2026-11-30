using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace Ghost.Desktop
{
    /// <summary>服务端说「这个端口已经有人用了」。</summary>
    internal sealed class PortBusyException : Exception
    {
        public PortBusyException(string message) : base(message) { }
    }

    /// <summary>
    /// 托管内置 Node 服务端：启动、等就绪、收日志、优雅退出（超时才整棵进程树杀掉）。
    /// 端口被占用时由调用方换端口重试；服务端通过退出码 3 表达端口冲突。
    /// </summary>
    internal sealed class ServerHost : IDisposable
    {
        private const string ReadyUrlTemplate = "http://127.0.0.1:{0}/";
        private const string HealthUrlTemplate = "http://127.0.0.1:{0}/health";

        private readonly string _installDir;
        private readonly DesktopConfig _config;
        private readonly object _gate = new object();
        private readonly object _logGate = new object();
        private readonly Queue<string> _tail = new Queue<string>();

        private Process _process;
        private StreamWriter _log;

        public ServerHost(string installDir, DesktopConfig config)
        {
            _installDir = installDir;
            _config = config;
            LogPath = Path.Combine(config.LogDir, "desktop-" + DateTime.Now.ToString("yyyyMMdd") + ".log");
        }

        public string LogPath { get; private set; }

        public DesktopConfig Config { get { return _config; } }

        public string Url { get { return string.Format(ReadyUrlTemplate, _config.WebPort); } }

        public string AdminUrl { get { return "http://127.0.0.1:" + _config.AdminPort + "/admin"; } }

        public string LanUrl { get { return "ws://" + LanAddress() + ":" + _config.BridgePort + "/ws"; } }

        public bool IsRunning
        {
            get
            {
                Process process = _process;
                return process != null && !process.HasExited;
            }
        }

        /// <summary>启动并等到就绪；端口冲突时自动换端口再试。</summary>
        public void StartWithRetry(int readyTimeoutMs = 90000)
        {
            Exception lastError = null;
            for (int attempt = 0; attempt < 3; attempt++)
            {
                Start();
                try
                {
                    WaitReady(readyTimeoutMs);
                    return;
                }
                catch (PortBusyException error)
                {
                    lastError = error;
                    Stop();
                    _config.ReassignPorts();
                    Write("[launcher] 端口冲突，已换到 bridge=" + _config.BridgePort + " admin=" + _config.AdminPort +
                          " market=" + _config.MarketPort + " web=" + _config.WebPort);
                }
                catch (Exception error)
                {
                    Stop();
                    throw new InvalidOperationException(error.Message, error);
                }
            }
            throw lastError ?? new InvalidOperationException("服务端启动失败");
        }

        public void Start()
        {
            lock (_gate)
            {
                if (_process != null) return;

                string nodeExe = Path.Combine(_installDir, "node", "node.exe");
                string script = Path.Combine(_installDir, "app", "server", "desktop.mjs");
                if (!File.Exists(nodeExe))
                {
                    throw new FileNotFoundException("安装不完整：找不到内置 Node 运行时 " + nodeExe);
                }
                if (!File.Exists(script))
                {
                    throw new FileNotFoundException("安装不完整：找不到服务端入口 " + script);
                }

                Directory.CreateDirectory(_config.LogDir);
                NormalizeEnvironment();
                _log = new StreamWriter(
                    new FileStream(LogPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite),
                    new UTF8Encoding(false));
                _log.AutoFlush = true;
                Write("=== " + DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " 启动桌面服务 ===");
                Write("[launcher] " + nodeExe + " " + script);
                Write("[launcher] 数据目录 " + _config.DataDir + " / AstrBot " + _config.AstrBotDir);

                var psi = new ProcessStartInfo();
                psi.FileName = nodeExe;
                psi.Arguments = "\"" + script + "\"";
                psi.WorkingDirectory = Path.Combine(_installDir, "app");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                psi.RedirectStandardInput = true;
                psi.RedirectStandardOutput = true;
                psi.RedirectStandardError = true;
                psi.StandardOutputEncoding = new UTF8Encoding(false);
                psi.StandardErrorEncoding = new UTF8Encoding(false);
                foreach (KeyValuePair<string, string> pair in _config.ToEnvironment())
                {
                    psi.EnvironmentVariables[pair.Key] = pair.Value;
                }
                psi.EnvironmentVariables["NODE_NO_WARNINGS"] = "1";

                var process = new Process();
                process.StartInfo = psi;
                process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { OnLine(e.Data, false); };
                process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { OnLine(e.Data, true); };

                process.Start();
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                _process = process;
            }
        }

        public void WaitReady(int timeoutMs)
        {
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            while (DateTime.UtcNow < deadline)
            {
                Process process = _process;
                if (process == null) throw new InvalidOperationException("服务端未启动");
                if (process.HasExited)
                {
                    Thread.Sleep(120);
                    int code = process.ExitCode;
                    string tail = TailText();
                    if (code == 3)
                    {
                        throw new PortBusyException("端口被占用。" + tail);
                    }
                    throw new InvalidOperationException("服务端提前退出（退出码 " + code + "）。" + tail);
                }

                if (HttpGetStatus(string.Format(ReadyUrlTemplate, _config.WebPort)) == 200 &&
                    HttpGetStatus(string.Format(HealthUrlTemplate, _config.AdminPort)) == 200)
                {
                    Write("[launcher] 服务已就绪：" + Url);
                    return;
                }
                Thread.Sleep(200);
            }
            throw new TimeoutException("本机服务在 " + (timeoutMs / 1000) + " 秒内没有就绪。" + TailText());
        }

        /// <summary>
        /// 只探测「本机服务是否已就绪」：Windows 服务模式下托盘不启动 Node，只等系统服务把端口开出来。
        /// </summary>
        public static bool WaitUntilReady(DesktopConfig config, int timeoutMs)
        {
            DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
            while (DateTime.UtcNow < deadline)
            {
                if (HttpGetStatus(string.Format(ReadyUrlTemplate, config.WebPort)) == 200 &&
                    HttpGetStatus(string.Format(HealthUrlTemplate, config.AdminPort)) == 200)
                {
                    return true;
                }
                Thread.Sleep(300);
            }
            return false;
        }

        public void Stop()
        {
            Process process;
            lock (_gate)
            {
                process = _process;
                if (process == null) return;
                _process = null;
            }

            try
            {
                if (!process.HasExited)
                {
                    try
                    {
                        process.StandardInput.WriteLine("quit");
                        process.StandardInput.Flush();
                    }
                    catch
                    {
                    }
                    if (!process.WaitForExit(8000))
                    {
                        Write("[launcher] 优雅退出超时，结束进程树 " + process.Id);
                        KillTree(process.Id);
                        process.WaitForExit(4000);
                    }
                }
            }
            catch
            {
            }
            finally
            {
                try { process.Dispose(); } catch { }
                lock (_logGate)
                {
                    if (_log != null)
                    {
                        try { _log.Flush(); _log.Dispose(); } catch { }
                        _log = null;
                    }
                }
            }
        }

        public void Dispose()
        {
            Stop();
        }

        private void OnLine(string line, bool stderr)
        {
            if (line == null) return;
            string text = stderr ? "[stderr] " + line : line;
            lock (_logGate)
            {
                if (_log != null)
                {
                    try { _log.WriteLine(text); } catch { }
                }
                _tail.Enqueue(text);
                while (_tail.Count > 60) _tail.Dequeue();
            }
        }

        private void Write(string line)
        {
            lock (_logGate)
            {
                if (_log != null)
                {
                    try { _log.WriteLine(line); } catch { }
                }
                _tail.Enqueue(line);
                while (_tail.Count > 60) _tail.Dequeue();
            }
        }

        private string TailText()
        {
            lock (_logGate)
            {
                if (_tail.Count == 0) return string.Empty;
                var builder = new StringBuilder(Environment.NewLine + "--- 服务端日志（最后 " + _tail.Count + " 行）---" + Environment.NewLine);
                foreach (string line in _tail) builder.AppendLine(line);
                return builder.ToString();
            }
        }

        /// <summary>
        /// .NET Framework 的 ProcessStartInfo.EnvironmentVariables 在读取时按原样枚举进程环境，
        /// 遇到同名不同大小写的变量（常见的 NO_PROXY / no_proxy 同时存在）会直接抛异常，
        /// 导致服务根本起不来。这里先把重复项收敛成一份，再交给子进程。
        /// </summary>
        private static void NormalizeEnvironment()
        {
            var seen = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            var duplicates = new List<string>();
            foreach (System.Collections.DictionaryEntry entry in Environment.GetEnvironmentVariables())
            {
                string key = entry.Key as string;
                if (key == null) continue;
                if (seen.ContainsKey(key))
                {
                    duplicates.Add(key);
                }
                else
                {
                    seen[key] = entry.Value as string;
                }
            }
            foreach (string key in duplicates)
            {
                try { Environment.SetEnvironmentVariable(key, null); } catch { }
            }
        }

        private static void KillTree(int pid)
        {
            try
            {
                var psi = new ProcessStartInfo("taskkill", "/PID " + pid + " /T /F");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (Process killer = Process.Start(psi))
                {
                    killer.WaitForExit(5000);
                }
            }
            catch
            {
            }
        }

        private static int HttpGetStatus(string url)
        {
            try
            {
                var request = (HttpWebRequest)WebRequest.Create(url);
                request.Proxy = null;
                request.Method = "GET";
                request.Timeout = 1000;
                request.ReadWriteTimeout = 1000;
                request.KeepAlive = false;
                using (var response = (HttpWebResponse)request.GetResponse())
                {
                    return (int)response.StatusCode;
                }
            }
            catch (WebException error)
            {
                var response = error.Response as HttpWebResponse;
                if (response != null)
                {
                    int status = (int)response.StatusCode;
                    response.Close();
                    return status;
                }
                return 0;
            }
            catch
            {
                return 0;
            }
        }

        /// <summary>局域网 IPv4（平板要填的地址）；没有网卡时回落到回环。</summary>
        public static string LanAddress()
        {
            try
            {
                var candidates = new List<string>();
                foreach (NetworkInterface nic in NetworkInterface.GetAllNetworkInterfaces())
                {
                    if (nic.OperationalStatus != OperationalStatus.Up) continue;
                    if (nic.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    if (nic.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                    foreach (UnicastIPAddressInformation info in nic.GetIPProperties().UnicastAddresses)
                    {
                        IPAddress address = info.Address;
                        if (address.AddressFamily != AddressFamily.InterNetwork) continue;
                        if (IPAddress.IsLoopback(address)) continue;
                        string text = address.ToString();
                        if (text.StartsWith("169.254.", StringComparison.Ordinal)) continue;
                        candidates.Add(text);
                    }
                }
                foreach (string address in candidates)
                {
                    if (address.StartsWith("192.168.", StringComparison.Ordinal)) return address;
                }
                if (candidates.Count > 0) return candidates[0];
            }
            catch
            {
            }
            return "127.0.0.1";
        }
    }
}
