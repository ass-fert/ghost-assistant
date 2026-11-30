using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;

namespace Ghost.Desktop
{
    /// <summary>
    /// 桌面配置：首次启动随机生成令牌与后台密码，端口被占用时自动换端口。
    /// 文件是给人看的 key=value。
    ///
    /// 两种运行形态各有一份配置，目录不同、互不影响：
    ///   - Windows 服务：%PROGRAMDATA%\GhostAssistant（SYSTEM 写，所有用户可读，托盘用它连服务）
    ///   - 便携/独立运行：%LOCALAPPDATA%\GhostAssistant（当前用户写）
    /// </summary>
    internal sealed class DesktopConfig
    {
        private const string PasswordAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
        private const int DefaultBridgePort = 8899;
        private const int DefaultAdminPort = 8090;
        private const int DefaultMarketPort = 8091;
        private const int DefaultWebPort = 8099;

        public string Token { get; set; }
        public string AdminPassword { get; set; }
        public int BridgePort { get; set; }
        public int AdminPort { get; set; }
        public int MarketPort { get; set; }
        public int WebPort { get; set; }
        public string CreatedAt { get; set; }

        /// <summary>配置与运行时数据所在的根目录（用户目录或 ProgramData）。</summary>
        public string BaseDir { get; private set; }

        public string ConfigPath { get; private set; }
        public string DataDir { get { return Path.Combine(BaseDir, "data"); } }
        public string AstrBotDir { get { return Path.Combine(BaseDir, "astrbot"); } }
        /// <summary>市场目录必须可写（首次启动要生成签名密钥），不能放在安装目录。</summary>
        public string MarketDir { get { return Path.Combine(BaseDir, "market"); } }
        public string LogDir { get { return Path.Combine(BaseDir, "logs"); } }

        /// <summary>便携/独立运行的数据目录（当前用户）。</summary>
        public static string UserBaseDir
        {
            get
            {
                return Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "GhostAssistant");
            }
        }

        /// <summary>Windows 服务的数据目录（机器级，服务以 LocalSystem 运行）。</summary>
        public static string ServiceBaseDir
        {
            get
            {
                return Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                    "GhostAssistant");
            }
        }

        public bool IsValid
        {
            get
            {
                return !string.IsNullOrEmpty(Token) && Token.Length >= 16
                    && !string.IsNullOrEmpty(AdminPassword) && AdminPassword.Length >= 12
                    && BridgePort > 0 && AdminPort > 0 && MarketPort > 0 && WebPort > 0;
            }
        }

        /// <summary>读出已有配置（不创建目录、不生成新令牌）；缺失或损坏返回 null。</summary>
        public static DesktopConfig LoadExisting(string baseDir)
        {
            string path = Path.Combine(baseDir, "desktop.cfg");
            if (!File.Exists(path)) return null;
            var config = new DesktopConfig();
            config.BaseDir = baseDir;
            config.ConfigPath = path;
            try
            {
                config.Read(path);
            }
            catch
            {
                return null;
            }
            return config.IsValid ? config : null;
        }

        /// <summary>读取配置；缺失或损坏时生成令牌/密码/端口并落盘（需要写权限）。</summary>
        public static DesktopConfig LoadOrCreate(string baseDir, string installDir)
        {
            DesktopConfig config = LoadExisting(baseDir);
            if (config != null)
            {
                config.EnsureDirs(installDir);
                return config;
            }

            Directory.CreateDirectory(baseDir);
            config = new DesktopConfig();
            config.BaseDir = baseDir;
            config.ConfigPath = Path.Combine(baseDir, "desktop.cfg");
            config.Token = NewToken();
            config.AdminPassword = NewPassword(18);
            config.CreatedAt = DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss");
            config.BridgePort = NextFreePort(DefaultBridgePort);
            config.AdminPort = NextFreePort(DefaultAdminPort);
            config.MarketPort = NextFreePort(DefaultMarketPort);
            config.WebPort = NextFreePort(DefaultWebPort);
            config.Save();
            config.EnsureDirs(installDir);
            return config;
        }

        private void EnsureDirs(string installDir)
        {
            Directory.CreateDirectory(DataDir);
            Directory.CreateDirectory(AstrBotDir);
            Directory.CreateDirectory(MarketDir);
            Directory.CreateDirectory(LogDir);
            SeedMarket(installDir);
        }

        /// <summary>
        /// 把安装目录里的市场样例（包 + 撤销列表）铺到数据目录；密钥/索引由市场模块首次启动时生成。
        /// 已经铺过就不动，避免覆盖用户装的插件。
        /// </summary>
        private void SeedMarket(string installDir)
        {
            try
            {
                if (Directory.GetFileSystemEntries(MarketDir).Length > 0) return;
                string template = Path.Combine(installDir, "app", "market");
                if (!Directory.Exists(template)) return;
                CopyDirectory(template, MarketDir);
            }
            catch
            {
            }
        }

        private static void CopyDirectory(string from, string to)
        {
            Directory.CreateDirectory(to);
            foreach (string file in Directory.GetFiles(from))
            {
                File.Copy(file, Path.Combine(to, Path.GetFileName(file)), true);
            }
            foreach (string dir in Directory.GetDirectories(from))
            {
                CopyDirectory(dir, Path.Combine(to, Path.GetFileName(dir)));
            }
        }

        public void ReassignPorts()
        {
            BridgePort = NextFreePort(DefaultBridgePort);
            AdminPort = NextFreePort(DefaultAdminPort);
            MarketPort = NextFreePort(DefaultMarketPort);
            WebPort = NextFreePort(DefaultWebPort);
            Save();
        }

        public void Save()
        {
            var text = new StringBuilder();
            text.AppendLine("# 幽灵 · AI 管家 桌面版配置（由安装程序首次启动时生成）");
            text.AppendLine("# 删除本文件会重新生成令牌、后台密码与端口；平板需要重新填写新令牌。");
            text.AppendLine("version=1");
            text.AppendLine("token=" + Token);
            text.AppendLine("adminPassword=" + AdminPassword);
            text.AppendLine("bridgePort=" + BridgePort.ToString(CultureInfo.InvariantCulture));
            text.AppendLine("adminPort=" + AdminPort.ToString(CultureInfo.InvariantCulture));
            text.AppendLine("marketPort=" + MarketPort.ToString(CultureInfo.InvariantCulture));
            text.AppendLine("webPort=" + WebPort.ToString(CultureInfo.InvariantCulture));
            text.AppendLine("createdAt=" + (CreatedAt ?? string.Empty));

            string temp = ConfigPath + ".tmp";
            File.WriteAllText(temp, text.ToString(), new UTF8Encoding(false));
            if (File.Exists(ConfigPath)) File.Delete(ConfigPath);
            File.Move(temp, ConfigPath);
        }

        private void Read(string path)
        {
            foreach (string raw in File.ReadAllLines(path))
            {
                string line = raw.Trim();
                if (line.Length == 0 || line.StartsWith("#", StringComparison.Ordinal)) continue;
                int split = line.IndexOf('=');
                if (split <= 0) continue;
                string key = line.Substring(0, split).Trim();
                string value = line.Substring(split + 1).Trim();
                switch (key)
                {
                    case "token": Token = value; break;
                    case "adminPassword": AdminPassword = value; break;
                    case "bridgePort": BridgePort = ParsePort(value); break;
                    case "adminPort": AdminPort = ParsePort(value); break;
                    case "marketPort": MarketPort = ParsePort(value); break;
                    case "webPort": WebPort = ParsePort(value); break;
                    case "createdAt": CreatedAt = value; break;
                }
            }
        }

        private static int ParsePort(string raw)
        {
            int value;
            if (int.TryParse(raw, NumberStyles.Integer, CultureInfo.InvariantCulture, out value) && value > 0 && value <= 65535)
            {
                return value;
            }
            return 0;
        }

        public static bool IsPortFree(int port)
        {
            TcpListener listener = null;
            try
            {
                listener = new TcpListener(IPAddress.Any, port);
                listener.ExclusiveAddressUse = true;
                listener.Start();
                return true;
            }
            catch (SocketException)
            {
                return false;
            }
            finally
            {
                if (listener != null) listener.Stop();
            }
        }

        /// <summary>从 preferred 开始找一个没被占用的端口（最多试 60 个）。</summary>
        public static int NextFreePort(int preferred)
        {
            for (int port = preferred; port < preferred + 60 && port <= 65535; port++)
            {
                if (IsPortFree(port)) return port;
            }
            throw new InvalidOperationException("找不到可用端口（已尝试 " + preferred + "-" + (preferred + 59) + "）");
        }

        public static string NewToken()
        {
            var bytes = new byte[24];
            using (var rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            var text = new StringBuilder(bytes.Length * 2);
            foreach (byte b in bytes) text.Append(b.ToString("x2", CultureInfo.InvariantCulture));
            return text.ToString();
        }

        public static string NewPassword(int length)
        {
            var bytes = new byte[length];
            using (var rng = new RNGCryptoServiceProvider())
            {
                rng.GetBytes(bytes);
            }
            var text = new StringBuilder(length);
            foreach (byte b in bytes) text.Append(PasswordAlphabet[b % PasswordAlphabet.Length]);
            return text.ToString();
        }

        public Dictionary<string, string> ToEnvironment()
        {
            var env = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            env["GHOST_ENV"] = "production";
            env["TOKEN"] = Token;
            env["ADMIN_PASSWORD"] = AdminPassword;
            env["BRIDGE_PORT"] = BridgePort.ToString(CultureInfo.InvariantCulture);
            env["ADMIN_PORT"] = AdminPort.ToString(CultureInfo.InvariantCulture);
            env["MARKET_PORT"] = MarketPort.ToString(CultureInfo.InvariantCulture);
            env["WEB_PORT"] = WebPort.ToString(CultureInfo.InvariantCulture);
            env["GHOST_DATA_DIR"] = DataDir;
            env["GHOST_MARKET_DIR"] = MarketDir;
            env["ASTRBOT_HOME"] = AstrBotDir;
            env["BIND_HOST"] = "0.0.0.0";
            env["WEB_HOST"] = "127.0.0.1";
            return env;
        }
    }
}
