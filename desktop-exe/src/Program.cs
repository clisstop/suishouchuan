// 随手传 · C# 版（单文件 exe，零依赖，只用系统自带的 .NET Framework）
// 目标：双击即可启动，自动打开浏览器；手机同 WiFi 访问 /m 收发文件。
// 说明：编译器是 .NET Framework 4.8 自带的 csc.exe（C# 5），所以不用字符串插值、?. 这些新语法。

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

static class Program
{
    const int MAX_TEXT = 20000;
    const long MAX_UPLOAD = 500L * 1024 * 1024;

    static string Root, WebDir, DataDir, ImgDir, DbPath;
    static Dictionary<string, byte[]> WebMem;
    static int Port = 8899;
    static bool OpenBrowser = true;

    static readonly object Lock = new object();
    static readonly JavaScriptSerializer Ser = new JavaScriptSerializer();
    static List<object> Items = new List<object>();
    static List<object> Groups = new List<object>();
    static Dictionary<string, object> Settings = new Dictionary<string, object>();
    static long Seq = 0, GSeq = 0, Rev = 1;

    static Mutex SingleMutex;

    [STAThread]
    static void Main(string[] args)
    {
        try { Run(args); }
        catch (Exception e) { LogError("启动失败：" + e.Message + "\n" + e.ToString()); }
    }

    static void Run(string[] args)
    {
        Root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
        WebDir = Path.Combine(Root, "web");

        /* 数据默认放在 exe 旁边的 data\；如果那里不可写（比如放在只读目录），退到 %LOCALAPPDATA% */
        string beside = Path.Combine(Root, "data");
        bool ok = false;
        try
        {
            Directory.CreateDirectory(beside);
            string probe = Path.Combine(beside, ".write-test");
            File.WriteAllText(probe, "1");
            File.Delete(probe);
            ok = true;
        }
        catch { }
        if (ok) DataDir = beside;
        else DataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "随手传", "data");

        ImgDir = Path.Combine(DataDir, "img");
        DbPath = Path.Combine(DataDir, "db.json");
        Directory.CreateDirectory(ImgDir);
        Ser.MaxJsonLength = int.MaxValue;
        Ser.RecursionLimit = 200;
        LoadEmbeddedWeb();

        bool tray = true;
        for (int i = 0; i < args.Length; i++)
        {
            string a = args[i];
            if (a == "--port" && i + 1 < args.Length) int.TryParse(args[++i], out Port);
            else if (a == "--no-open") OpenBrowser = false;
            else if (a == "--no-tray") tray = false;
        }
        if (Port <= 0) Port = 8899;

        /* 已经开着一个了：不再抢端口，直接把浏览器指过去（避免双击两次出现两个实例） */
        bool fresh;
        SingleMutex = new Mutex(true, "Local\\shoushouchuan-single", out fresh);
        if (!fresh)
        {
            int p2 = ReadPortFile();
            try { Process.Start(new ProcessStartInfo("http://127.0.0.1:" + p2 + "/")); }
            catch { }
            return;
        }

        Load();

        /* 端口被占就往后挪，最多试 12 个（和 Node 版行为一致） */
        TcpListener listener = null;
        int startPort = Port;
        for (int p = startPort; p < startPort + 12; p++)
        {
            try
            {
                TcpListener l = new TcpListener(IPAddress.Any, p);
                l.Start();
                listener = l;
                Port = p;
                break;
            }
            catch { }
        }
        if (listener == null) { LogError("端口 " + startPort + " 起的 12 个端口都被占用"); return; }

        WritePortFile(Port);
        ThreadPool.SetMinThreads(24, 24);

        PrintBanner();
        if (OpenBrowser)
        {
            try { Process.Start(new ProcessStartInfo("http://127.0.0.1:" + Port + "/")); }
            catch { }
        }

        /* 收连接放到后台线程，主线程留给托盘图标的消息循环 */
        Thread sv = new Thread(delegate ()
        {
            while (true)
            {
                TcpClient c;
                try { c = listener.AcceptTcpClient(); }
                catch { break; }
                ThreadPool.QueueUserWorkItem(HandleClient, c);
            }
        });
        sv.IsBackground = true;
        sv.Name = "http";
        sv.Start();

        if (tray && !StartTray()) HangForever();
    }

    static void HangForever()
    {
        /* 没有托盘（比如极简系统）时保持进程活着，只能任务管理器结束 */
        while (true) Thread.Sleep(60000);
    }

    static void WritePortFile(int port)
    {
        try { File.WriteAllText(Path.Combine(DataDir, "port.txt"), port.ToString()); }
        catch { }
    }

    static int ReadPortFile()
    {
        try
        {
            string full = Path.Combine(Root, "data", "port.txt");
            if (!File.Exists(full))
                full = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "随手传", "data", "port.txt");
            if (File.Exists(full))
            {
                int p;
                if (int.TryParse(File.ReadAllText(full).Trim(), out p) && p > 0 && p < 65536) return p;
            }
        }
        catch { }
        return 8899;
    }

    static System.Windows.Forms.NotifyIcon _tray;

    /* 托盘图标：右下角有个小图标，右键能「打开页面 / 复制手机地址 / 打开数据目录 / 退出」，
       双击直接打开页面。这就是无窗口版「怎么停服务」的答案，不用去任务管理器。 */
    static bool StartTray()
    {
        try
        {
            System.Windows.Forms.NotifyIcon ni = new System.Windows.Forms.NotifyIcon();
            ni.Icon = System.Drawing.SystemIcons.Application;
            ni.Text = "随手传 · " + Port + "（双击打开页面，右键可退出）";
            ni.Visible = true;

            System.Windows.Forms.ContextMenuStrip menu = new System.Windows.Forms.ContextMenuStrip();

            System.Windows.Forms.ToolStripMenuItem mOpen = new System.Windows.Forms.ToolStripMenuItem("打开电脑端页面");
            mOpen.Click += delegate { OpenUrl("http://127.0.0.1:" + Port + "/"); };

            System.Windows.Forms.ToolStripMenuItem mPhone = new System.Windows.Forms.ToolStripMenuItem("复制手机地址");
            mPhone.Click += delegate
            {
                try { System.Windows.Forms.Clipboard.SetText(PhoneUrl()); }
                catch { }
            };

            System.Windows.Forms.ToolStripMenuItem mData = new System.Windows.Forms.ToolStripMenuItem("打开数据目录");
            mData.Click += delegate
            {
                try { Process.Start("explorer.exe", "\"" + DataDir + "\""); }
                catch { }
            };

            System.Windows.Forms.ToolStripMenuItem mQuit = new System.Windows.Forms.ToolStripMenuItem("退出（停止服务）");
            mQuit.Click += delegate
            {
                try
                {
                    ni.Visible = false;
                    ni.Dispose();
                }
                catch { }
                try { Environment.Exit(0); }
                catch { }
            };

            menu.Items.Add(mOpen);
            menu.Items.Add(mPhone);
            menu.Items.Add(mData);
            menu.Items.Add(new System.Windows.Forms.ToolStripSeparator());
            menu.Items.Add(mQuit);

            ni.ContextMenuStrip = menu;
            ni.DoubleClick += delegate { OpenUrl("http://127.0.0.1:" + Port + "/"); };
            try
            {
                ni.ShowBalloonTip(5000, "随手传已启动", "手机连同一个 WiFi，打开 " + PhoneUrl(), System.Windows.Forms.ToolTipIcon.Info);
            }
            catch { }

            _tray = ni;
            System.Windows.Forms.Application.Run();
            return true;
        }
        catch (Exception e)
        {
            LogError("托盘图标没起来（不影响收发）：" + e.Message);
            return false;
        }
    }

    static string PhoneUrl()
    {
        List<string> ips = LanIPs();
        string host = ips.Count > 0 ? ips[0] : "127.0.0.1";
        return "http://" + host + ":" + Port + "/m";
    }

    static void OpenUrl(string url)
    {
        try { Process.Start(new ProcessStartInfo(url)); }
        catch { }
    }

    static void LogError(string msg)
    {
        try
        {
            Directory.CreateDirectory(DataDir ?? AppDomain.CurrentDomain.BaseDirectory);
            File.AppendAllText(Path.Combine(DataDir ?? AppDomain.CurrentDomain.BaseDirectory, "error.log"),
                NowStr() + "  " + msg + "\r\n", Encoding.UTF8);
        }
        catch { }
        try { Console.WriteLine(msg); } catch { }
    }

    static void PrintBanner()
    {
        string line = new string('=', 48);
        List<string> ips = LanIPs();
        Console.WriteLine(line);
        Console.WriteLine(" 随手传（C# 版）已启动");
        Console.WriteLine(" 电脑端 : http://127.0.0.1:" + Port);
        for (int i = 0; i < ips.Count && i < 3; i++)
            Console.WriteLine(" 手机端 : http://" + ips[i] + ":" + Port + "/m");
        Console.WriteLine(" 数据目录: " + DataDir);
        if (WebMem != null && WebMem.Count > 0)
            Console.WriteLine(" 前端   : 内嵌 " + WebMem.Count + " 个文件（exe 自带，不需要 web 目录）");
        else if (!File.Exists(Path.Combine(WebDir, "index.html")))
            Console.WriteLine(" 提示   : web 目录里没有 index.html，页面会打不开");
        Console.WriteLine(" 停止  : 关掉这个窗口（任务管理器里结束「随手传.exe」也行）");
        Console.WriteLine(line);
    }

    static List<string> LanIPs()
    {
        List<string> list = new List<string>();
        try
        {
            foreach (NetworkInterface ni in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (ni.OperationalStatus != OperationalStatus.Up) continue;
                if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                foreach (UnicastIPAddressInformation ua in ni.GetIPProperties().UnicastAddresses)
                {
                    if (ua.Address.AddressFamily != AddressFamily.InterNetwork) continue;
                    string s = ua.Address.ToString();
                    if (s.StartsWith("169.254.")) continue;
                    list.Add(s);
                }
            }
        }
        catch { }
        list.Sort(delegate (string a, string b)
        {
            return Rank(a).CompareTo(Rank(b));
        });
        return list;
    }

    static int Rank(string ip)
    {
        if (ip.StartsWith("192.168.")) return 0;
        if (ip.StartsWith("10.")) return 1;
        if (ip.StartsWith("172.")) return 2;
        return 5;
    }

    /* ---------------- 连接处理 ---------------- */

    static void HandleClient(object state)
    {
        TcpClient client = (TcpClient)state;
        try
        {
            client.ReceiveTimeout = 60000;
            client.SendTimeout = 60000;
            using (client)
            using (NetworkStream raw = client.GetStream())
            {
                Reader rd = new Reader(raw);
                string reqLine = rd.ReadLine();
                if (string.IsNullOrEmpty(reqLine)) return;
                string[] seg = reqLine.Split(' ');
                if (seg.Length < 2) return;
                string method = seg[0].ToUpperInvariant();
                string target = seg[1];

                Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                string hl;
                int guard = 0;
                while ((hl = rd.ReadLine()) != null && hl.Length > 0)
                {
                    int c = hl.IndexOf(':');
                    if (c > 0) headers[hl.Substring(0, c).Trim()] = hl.Substring(c + 1).Trim();
                    if (++guard > 100) break;
                }

                string path = target, query = "";
                int qi = target.IndexOf('?');
                if (qi >= 0) { path = target.Substring(0, qi); query = target.Substring(qi + 1); }
                path = Uri.UnescapeDataString(path);

                Route(raw, rd, method, path, query, headers);
            }
        }
        catch { }
    }

    static void Route(NetworkStream s, Reader rd, string method, string path, string query, Dictionary<string, string> headers)
    {
        if (path.StartsWith("/media/"))
        {
            if (method != "GET" && method != "HEAD") { SendJson(s, 405, Map("ok", false, "error", "method not allowed")); return; }
            ServeMedia(s, path, method == "HEAD");
            return;
        }

        if (path.StartsWith("/api/"))
        {
            /* --- 上传：请求体直接流到磁盘，不占内存 --- */
            if ((path == "/api/upload" || path == "/api/img") && method == "POST")
            {
                HandleUpload(s, rd, headers);
                return;
            }

            if (method == "GET")
            {
                if (path == "/api/health") { SendJson(s, 200, Map("ok", true, "rev", Rev, "time", NowStr())); return; }
                if (path == "/api/state") { HandleState(s, QueryGet(query, "rev"), QueryGet(query, "view"), QueryGet(query, "q"), QueryGet(query, "dev")); return; }
                if (path == "/api/export") { HandleExport(s); return; }
                SendJson(s, 404, Map("ok", false, "error", "not found"));
                return;
            }

            if (method == "POST")
            {
                byte[] body = ReadBody(rd, headers, 64L * 1024 * 1024);
                Dictionary<string, object> p;
                try { p = body.Length > 0 ? (Ser.DeserializeObject(Encoding.UTF8.GetString(body)) as Dictionary<string, object>) : new Dictionary<string, object>(); }
                catch { SendJson(s, 400, Map("ok", false, "error", "数据格式错误")); return; }
                if (p == null) p = new Dictionary<string, object>();

                List<long> ids = Ids(p);

                if (path == "/api/clientlog")
                {
                    try
                    {
                        string line = NowStr() + "  " + ClientIp(s) + "  " + Ser.Serialize(p) + "\n";
                        string f = Path.Combine(DataDir, "client.log");
                        FileInfo fi = new FileInfo(f);
                        if (fi.Exists && fi.Length > 256 * 1024) fi.Delete();
                        File.AppendAllText(f, line, Encoding.UTF8);
                    }
                    catch { }
                    SendJson(s, 200, Map("ok", true));
                    return;
                }

                string callerDev = Header(headers, "x-device-id");
                bool allowAllDelete = callerDev.Length == 0 || Str(Settings, "openDelete") == "True";

                if (path == "/api/send")
                {
                    Dictionary<string, object> merged = new Dictionary<string, object>(p);
                    if (!merged.ContainsKey("devId") || string.IsNullOrEmpty(Convert.ToString(merged["devId"])))
                        merged["devId"] = callerDev;
                    if (!merged.ContainsKey("devName") || string.IsNullOrEmpty(Convert.ToString(merged["devName"])))
                        merged["devName"] = UrlDecode(Header(headers, "x-device-name"));
                    List<long> added;
                    try { added = Add(merged); }
                    catch (Exception e) { SendJson(s, 400, Map("ok", false, "error", e.Message)); return; }
                    SendJson(s, 200, Map("ok", true, "ids", added, "rev", Rev));
                    return;
                }
                if (path == "/api/fav") { int n = Fav(ids, Truthy(p, "fav")); SendJson(s, 200, Map("ok", true, "count", n, "rev", Rev)); return; }
                if (path == "/api/move") { int n = Move(ids, GetLong(p, "gid", 0)); SendJson(s, 200, Map("ok", true, "count", n, "rev", Rev)); return; }
                if (path == "/api/delete")
                {
                    int removed, denied;
                    Remove(ids, callerDev, allowAllDelete, out removed, out denied);
                    SendJson(s, 200, Map2("ok", true, "count", removed, "denied", denied,
                        "error", denied > 0 ? "有 " + denied + " 条不是你发的，删不了" : "", "rev", Rev));
                    return;
                }
                if (path == "/api/settings")
                {
                    if (callerDev.Length > 0) { SendJson(s, 403, Map("ok", false, "error", "只有电脑端能改这个开关")); return; }
                    lock (Lock)
                    {
                        if (p.ContainsKey("openDelete")) Settings["openDelete"] = Truthy(p, "openDelete");
                        Save();
                        Rev++;
                    }
                    SendJson(s, 200, Map2("ok", true, "settings", Map("openDelete", Truthy(Settings, "openDelete"), "devMode", false), "rev", Rev));
                    return;
                }
                if (path == "/api/group")
                {
                    string action = GetStr(p, "action");
                    try
                    {
                        if (action == "create")
                        {
                            Dictionary<string, object> g = CreateGroup(GetStr(p, "name"));
                            SendJson(s, 200, Map2("ok", true, "id", g["id"], "rev", Rev));
                            return;
                        }
                        if (action == "rename")
                        {
                            Dictionary<string, object> g = RenameGroup(GetLong(p, "id", 0), GetStr(p, "name"));
                            SendJson(s, 200, Map2("ok", true, "id", g["id"], "rev", Rev));
                            return;
                        }
                        if (action == "delete") { DeleteGroup(GetLong(p, "id", 0)); SendJson(s, 200, Map("ok", true, "rev", Rev)); return; }
                    }
                    catch (Exception e) { SendJson(s, 400, Map("ok", false, "error", e.Message)); return; }
                    SendJson(s, 400, Map("ok", false, "error", "未知操作"));
                    return;
                }

                SendJson(s, 404, Map("ok", false, "error", "not found"));
                return;
            }

            SendJson(s, 405, Map("ok", false, "error", "method not allowed"));
            return;
        }

        if (method == "GET" || method == "HEAD") { ServeStatic(s, path, method == "HEAD"); return; }
        SendJson(s, 405, Map("ok", false, "error", "method not allowed"));
    }

    /* ---------------- 接口实现 ---------------- */

    static void HandleState(NetworkStream s, string revRaw, string view, string q, string dev)
    {
        long revVal = 0;
        bool hasRev = revRaw != null && revRaw.Length > 0 && long.TryParse(revRaw, out revVal);
        if (hasRev && revVal == Rev) { SendJson(s, 200, Map("unchanged", true, "rev", Rev)); return; }

        List<string> ips = LanIPs();
        string host = ips.Count > 0 ? ips[0] : "127.0.0.1";

        List<object> rows = new List<object>();
        Dictionary<string, object> payload = new Dictionary<string, object>();
        lock (Lock)
        {
            foreach (object o in List(FirstNonEmpty(view, "all"), q, dev)) rows.Add(ToWire((Dictionary<string, object>)o));
            payload["unchanged"] = false;
            payload["rev"] = Rev;
            payload["items"] = rows;
            payload["groups"] = GroupsWithCount();
            payload["counts"] = Counts();
            payload["devices"] = Devices();
            payload["settings"] = Map("openDelete", Truthy(Settings, "openDelete"), "devMode", false);
        }
        payload["server"] = Map("port", Port, "ips", ips, "phone_url", "http://" + host + ":" + Port + "/m", "need_code", false);
        SendJson(s, 200, payload);
    }

    static void HandleExport(NetworkStream s)
    {
        Dictionary<string, object> all = new Dictionary<string, object>();
        lock (Lock)
        {
            all["seq"] = Seq;
            all["gseq"] = GSeq;
            all["settings"] = Settings;
            all["items"] = Items;
            all["groups"] = Groups;
        }
        byte[] body = Encoding.UTF8.GetBytes(Ser.Serialize(all));
        Dictionary<string, string> h = new Dictionary<string, string>();
        h["Content-Type"] = "application/json; charset=utf-8";
        h["Content-Disposition"] = "attachment; filename=\"suishouchuan-export.json\"";
        SendRaw(s, 200, "OK", body, h, false);
    }

    static void HandleUpload(NetworkStream s, Reader rd, Dictionary<string, string> headers)
    {
        long len;
        if (!long.TryParse(Header(headers, "content-length"), out len) || len <= 0) { SendJson(s, 400, Map("ok", false, "error", "没有内容")); return; }
        if (len > MAX_UPLOAD) { SendJson(s, 413, Map("ok", false, "error", "单个文件超过 500MB")); return; }

        string orig = UrlDecode(Header(headers, "x-file-name")).Replace("\\", "").Replace("/", "").Replace("\"", "");
        if (orig.Length > 120) orig = orig.Substring(orig.Length - 120);
        string ext = Path.GetExtension(orig);
        if (!Regex.IsMatch(ext, "^\\.[a-zA-Z0-9]{1,8}$")) ext = ".bin";
        ext = ext.ToLowerInvariant();

        string name = Guid.NewGuid().ToString("N") + ext;
        string full = Path.Combine(ImgDir, name);
        long got = 0;
        try
        {
            using (FileStream fs = new FileStream(full, FileMode.Create, FileAccess.Write))
            {
                byte[] buf = new byte[65536];
                while (got < len)
                {
                    int want = (int)Math.Min(buf.Length, len - got);
                    int n = rd.Read(buf, 0, want);
                    if (n <= 0) throw new IOException("传到一半断了");
                    fs.Write(buf, 0, n);
                    got += n;
                }
            }
        }
        catch
        {
            try { File.Delete(full); } catch { }
            SendJson(s, 400, Map("ok", false, "error", "上传中断"));
            return;
        }

        SendJson(s, 200, Map2("ok", true, "name", name, "size", got, "mime", MimeOf(ext), "orig", orig));
    }

    static void ServeMedia(NetworkStream s, string path, bool head)
    {
        string name = path.Substring("/media/".Length);
        if (!Regex.IsMatch(name, "^[0-9a-f]{32}\\.[a-z0-9]{1,8}$")) { SendJson(s, 400, Map("ok", false, "error", "bad file")); return; }
        string full = Path.Combine(ImgDir, name);
        if (!File.Exists(full)) { SendJson(s, 404, Map("ok", false, "error", "not found")); return; }
        SendFile(s, full, MimeOf(Path.GetExtension(name).ToLowerInvariant()), head, "public, max-age=86400");
    }

    static void ServeStatic(NetworkStream s, string path, bool head)
    {
        string rel = path;
        if (rel == "/" || rel == "") rel = "/index.html";
        if (rel == "/m" || rel == "/m/") rel = "/m.html";
        if (rel.IndexOf("..", StringComparison.Ordinal) >= 0) { SendJson(s, 400, Map("ok", false, "error", "bad path")); return; }

        string full = null;
        try
        {
            string cand = Path.GetFullPath(Path.Combine(WebDir, rel.TrimStart('/').Replace('/', '\\')));
            if (cand.StartsWith(WebDir, StringComparison.OrdinalIgnoreCase) && File.Exists(cand)) full = cand;
        }
        catch { }

        string ext = Path.GetExtension(rel).ToLowerInvariant();
        string cache = rel.IndexOf("/assets/", StringComparison.OrdinalIgnoreCase) >= 0
            ? "public, max-age=31536000, immutable"
            : "no-cache";

        /* 磁盘上有就用磁盘的（方便临时替换），否则用 exe 内嵌的那份 */
        if (full != null) { SendFile(s, full, MimeOf(ext), head, cache); return; }

        byte[] buf;
        if (WebMem != null && WebMem.TryGetValue(rel.TrimStart('/').ToLowerInvariant(), out buf))
        {
            Dictionary<string, string> h = new Dictionary<string, string>();
            h["Content-Type"] = MimeOf(ext);
            h["Cache-Control"] = cache;
            SendRaw(s, 200, "OK", buf, h, head);
            return;
        }

        if (rel == "/index.html")
        {
            byte[] hint = Encoding.UTF8.GetBytes("<!doctype html><meta charset=utf-8><title>随手传</title><body style=\"font:15px system-ui;background:#0e1116;color:#e6ebf2;padding:60px;line-height:2\"><h2>没有前端文件</h2><p>这个 exe 编译时没把 web 打包进去。双击 build.bat 重新编译一次。</p>");
            Dictionary<string, string> hh = new Dictionary<string, string>();
            hh["Content-Type"] = "text/html; charset=utf-8";
            SendRaw(s, 200, "OK", hint, hh, head);
            return;
        }
        SendJson(s, 404, Map("ok", false, "error", "not found"));
    }

    /* 把编译进 exe 的 web\* 读进内存；资源名形如 web__assets__m-xxxx.js */
    static void LoadEmbeddedWeb()
    {
        WebMem = new Dictionary<string, byte[]>();
        Assembly asm = Assembly.GetExecutingAssembly();
        string[] names;
        try { names = asm.GetManifestResourceNames(); }
        catch { names = new string[0]; }
        foreach (string n in names)
        {
            if (n == null || !n.StartsWith("web__", StringComparison.OrdinalIgnoreCase)) continue;
            string key = n.Substring("web__".Length).Replace("__", "/").ToLowerInvariant();
            try
            {
                using (Stream st = asm.GetManifestResourceStream(n))
                {
                    if (st == null) continue;
                    byte[] buf = new byte[st.Length];
                    int off = 0;
                    while (off < buf.Length)
                    {
                        int r = st.Read(buf, off, buf.Length - off);
                        if (r <= 0) break;
                        off += r;
                    }
                    WebMem[key] = buf;
                }
            }
            catch { }
        }
    }

    /* ---------------- 数据操作 ---------------- */

    static List<long> Add(Dictionary<string, object> p)
    {
        string dev = Trim(GetStr(p, "devId"), 40);
        string device = Trim(GetStr(p, "devName"), 40);
        string sender = Trim(GetStr(p, "sender"), 20);
        if (sender.Length == 0) sender = device.Length > 0 ? device : "手机";
        long gid = GetLong(p, "gid", 0);
        string text = Trim(GetStr(p, "text"), MAX_TEXT);

        List<object> images = p.ContainsKey("images") && p["images"] is object[] ? new List<object>((object[])p["images"]) : new List<object>();
        List<object> files = p.ContainsKey("files") && p["files"] is object[] ? new List<object>((object[])p["files"]) : new List<object>();
        if (images.Count > 9) images = images.GetRange(0, 9);
        if (files.Count > 9) files = files.GetRange(0, 9);
        if (text.Length == 0 && images.Count == 0 && files.Count == 0) throw new Exception("没有内容");

        string at = NowStr();
        List<long> ids = new List<long>();
        bool carried = false;

        lock (Lock)
        {
            foreach (object o in images)
            {
                Dictionary<string, object> im = o as Dictionary<string, object>;
                string stored = im != null ? GetStr(im, "name") : "";
                if (!ValidStored(stored)) continue;
                Dictionary<string, object> item = NewItem("image");
                item["content"] = carried ? "" : text;
                item["img"] = stored;
                item["size"] = new FileInfo(Path.Combine(ImgDir, stored)).Length;
                Fill(item, gid, sender, dev, device, at);
                Items.Add(item);
                ids.Add(Convert.ToInt64(item["id"]));
                carried = true;
            }

            foreach (object o in files)
            {
                Dictionary<string, object> f = o as Dictionary<string, object>;
                string stored = f != null ? GetStr(f, "name") : "";
                if (!ValidStored(stored)) continue;
                Dictionary<string, object> item = NewItem("file");
                item["content"] = carried ? "" : text;
                item["img"] = "";
                item["file"] = stored;
                item["name"] = Trim(f.ContainsKey("orig") ? Convert.ToString(f["orig"]) : "文件", 120);
                if (Convert.ToString(item["name"]).Length == 0) item["name"] = "文件";
                item["mime"] = Trim(Convert.ToString(f.ContainsKey("mime") ? f["mime"] : ""), 80);
                item["size"] = new FileInfo(Path.Combine(ImgDir, stored)).Length;
                Fill(item, gid, sender, dev, device, at);
                Items.Add(item);
                ids.Add(Convert.ToInt64(item["id"]));
                carried = true;
            }

            if (ids.Count == 0)
            {
                string kind = GetStr(p, "kind");
                if (kind != "text" && kind != "link") kind = Regex.IsMatch(text, "^https?://\\S+$") ? "link" : "text";
                Dictionary<string, object> item = NewItem(kind);
                item["content"] = text;
                item["img"] = "";
                item["size"] = Encoding.UTF8.GetByteCount(text);
                Fill(item, gid, sender, dev, device, at);
                Items.Add(item);
                ids.Add(Convert.ToInt64(item["id"]));
            }

            Save();
            Rev++;
        }
        return ids;
    }

    static Dictionary<string, object> NewItem(string kind)
    {
        Dictionary<string, object> it = new Dictionary<string, object>();
        it["id"] = ++Seq;
        it["kind"] = kind;
        it["content"] = "";
        it["img"] = "";
        it["size"] = 0;
        it["gid"] = 0;
        it["fav"] = 0;
        it["sender"] = "";
        it["dev"] = "";
        it["device"] = "";
        it["at"] = NowStr();
        return it;
    }

    static void Fill(Dictionary<string, object> it, long gid, string sender, string dev, string device, string at)
    {
        it["gid"] = gid;
        it["sender"] = sender;
        it["dev"] = dev;
        it["device"] = device;
        it["at"] = at;
    }

    static bool ValidStored(string n)
    {
        if (!Regex.IsMatch(n ?? "", "^[0-9a-f]{32}\\.[a-z0-9]{1,8}$")) return false;
        return File.Exists(Path.Combine(ImgDir, n));
    }

    static int Fav(List<long> ids, bool value)
    {
        int n = 0;
        lock (Lock)
        {
            foreach (object o in Items)
            {
                Dictionary<string, object> it = (Dictionary<string, object>)o;
                if (ids.Contains(Convert.ToInt64(it["id"]))) { it["fav"] = value ? 1 : 0; n++; }
            }
            if (n > 0) { Save(); Rev++; }
        }
        return n;
    }

    static int Move(List<long> ids, long gid)
    {
        int n = 0;
        lock (Lock)
        {
            foreach (object o in Items)
            {
                Dictionary<string, object> it = (Dictionary<string, object>)o;
                if (ids.Contains(Convert.ToInt64(it["id"]))) { it["gid"] = gid; n++; }
            }
            if (n > 0) { Save(); Rev++; }
        }
        return n;
    }

    static void Remove(List<long> ids, string dev, bool allowAll, out int removed, out int denied)
    {
        removed = 0; denied = 0;
        lock (Lock)
        {
            List<object> keep = new List<object>();
            foreach (object o in Items)
            {
                Dictionary<string, object> it = (Dictionary<string, object>)o;
                if (!ids.Contains(Convert.ToInt64(it["id"]))) { keep.Add(it); continue; }
                if (!allowAll && (dev.Length == 0 || GetStr(it, "dev") != dev)) { denied++; keep.Add(it); continue; }
                removed++;
                string local = GetStr(it, "file");
                if (local.Length == 0) local = GetStr(it, "img");
                if (local.Length > 0) { try { File.Delete(Path.Combine(ImgDir, local)); } catch { } }
            }
            Items = keep;
            if (removed > 0) { Save(); Rev++; }
        }
    }

    static Dictionary<string, object> CreateGroup(string name)
    {
        name = Trim(name, 20);
        if (name.Length == 0) throw new Exception("分组名不能为空");
        lock (Lock)
        {
            foreach (object o in Groups)
                if (GetStr((Dictionary<string, object>)o, "name") == name) throw new Exception("已有同名分组");
            Dictionary<string, object> g = new Dictionary<string, object>();
            g["id"] = ++GSeq;
            g["name"] = name;
            g["at"] = NowStr();
            Groups.Add(g);
            Save();
            Rev++;
            return g;
        }
    }

    static Dictionary<string, object> RenameGroup(long id, string name)
    {
        name = Trim(name, 20);
        if (name.Length == 0) throw new Exception("分组名不能为空");
        lock (Lock)
        {
            Dictionary<string, object> hit = null;
            foreach (object o in Groups)
            {
                Dictionary<string, object> g = (Dictionary<string, object>)o;
                if (GetStr(g, "name") == name && Convert.ToInt64(g["id"]) != id) throw new Exception("已有同名分组");
                if (Convert.ToInt64(g["id"]) == id) hit = g;
            }
            if (hit == null) throw new Exception("分组不存在");
            hit["name"] = name;
            Save();
            Rev++;
            return hit;
        }
    }

    static void DeleteGroup(long id)
    {
        lock (Lock)
        {
            List<object> keep = new List<object>();
            foreach (object o in Groups)
                if (Convert.ToInt64(((Dictionary<string, object>)o)["id"]) != id) keep.Add(o);
            Groups = keep;
            foreach (object o in Items)
            {
                Dictionary<string, object> it = (Dictionary<string, object>)o;
                if (Convert.ToInt64(it["gid"]) == id) it["gid"] = 0L;
            }
            Save();
            Rev++;
        }
    }

    static List<object> List(string view, string q, string dev)
    {
        List<object> rows = new List<object>();
        string key = (q ?? "").ToLowerInvariant();
        foreach (object o in Items)
        {
            Dictionary<string, object> it = (Dictionary<string, object>)o;
            if (view == "fav" && Convert.ToInt64(it["fav"]) == 0) continue;
            if (view == "ungrouped" && Convert.ToInt64(it["gid"]) != 0) continue;
            if (view != null && view.StartsWith("g:"))
            {
                long gid;
                if (!long.TryParse(view.Substring(2), out gid) || Convert.ToInt64(it["gid"]) != gid) continue;
            }
            if (!string.IsNullOrEmpty(dev) && GetStr(it, "dev") != dev) continue;
            if (key.Length > 0)
            {
                string blob = (GetStr(it, "content") + " " + GetStr(it, "sender") + " " + GetStr(it, "device")).ToLowerInvariant();
                if (blob.IndexOf(key, StringComparison.Ordinal) < 0) continue;
            }
            rows.Add(it);
        }
        rows.Sort(delegate (object a, object b)
        {
            return Convert.ToInt64(((Dictionary<string, object>)b)["id"]).CompareTo(Convert.ToInt64(((Dictionary<string, object>)a)["id"]));
        });
        if (rows.Count > 300) rows = rows.GetRange(0, 300);
        return rows;
    }

    static List<object> GroupsWithCount()
    {
        List<object> outList = new List<object>();
        List<object> sorted = new List<object>(Groups);
        sorted.Sort(delegate (object a, object b)
        {
            return Convert.ToInt64(((Dictionary<string, object>)a)["id"]).CompareTo(Convert.ToInt64(((Dictionary<string, object>)b)["id"]));
        });
        foreach (object o in sorted)
        {
            Dictionary<string, object> g = (Dictionary<string, object>)o;
            long gid = Convert.ToInt64(g["id"]);
            int count = 0;
            foreach (object io in Items)
                if (Convert.ToInt64(((Dictionary<string, object>)io)["gid"]) == gid) count++;
            outList.Add(Map("id", gid, "name", g["name"], "count", count));
        }
        return outList;
    }

    static Dictionary<string, object> Counts()
    {
        int all = Items.Count, fav = 0, ungrouped = 0;
        foreach (object o in Items)
        {
            Dictionary<string, object> it = (Dictionary<string, object>)o;
            if (Convert.ToInt64(it["fav"]) != 0) fav++;
            if (Convert.ToInt64(it["gid"]) == 0) ungrouped++;
        }
        return Map("all", all, "fav", fav, "ungrouped", ungrouped);
    }

    static List<object> Devices()
    {
        Dictionary<string, Dictionary<string, object>> map = new Dictionary<string, Dictionary<string, object>>();
        foreach (object o in Items)
        {
            Dictionary<string, object> it = (Dictionary<string, object>)o;
            string dev = GetStr(it, "dev");
            if (dev.Length == 0) continue;
            Dictionary<string, object> cur;
            if (!map.TryGetValue(dev, out cur))
            {
                cur = new Dictionary<string, object>();
                cur["dev"] = dev;
                cur["name"] = GetStr(it, "device");
                if (Convert.ToString(cur["name"]).Length == 0) cur["name"] = "未知设备";
                cur["count"] = 0;
                cur["at"] = "";
                map[dev] = cur;
            }
            cur["count"] = Convert.ToInt32(cur["count"]) + 1;
            string dn = GetStr(it, "device");
            if (dn.Length > 0) cur["name"] = dn;
            string at = GetStr(it, "at");
            if (at.CompareTo(Convert.ToString(cur["at"])) > 0) cur["at"] = at;
        }
        List<object> list = new List<object>();
        foreach (KeyValuePair<string, Dictionary<string, object>> kv in map) list.Add(kv.Value);
        list.Sort(delegate (object a, object b)
        {
            string sa = Convert.ToString(((Dictionary<string, object>)a)["at"]);
            string sb = Convert.ToString(((Dictionary<string, object>)b)["at"]);
            return sb.CompareTo(sa);
        });
        return list;
    }

    static Dictionary<string, object> ToWire(Dictionary<string, object> it)
    {
        Dictionary<string, object> w = new Dictionary<string, object>();
        w["id"] = Convert.ToInt64(it["id"]);
        w["kind"] = GetStr(it, "kind");
        w["content"] = GetStr(it, "content");
        string img = GetStr(it, "img");
        w["img"] = img.Length > 0 ? "/media/" + img : "";
        string file = GetStr(it, "file");
        w["file"] = file.Length > 0 ? "/media/" + file : "";
        w["name"] = GetStr(it, "name");
        w["mime"] = GetStr(it, "mime");
        w["size"] = Convert.ToInt64(it["size"]);
        w["gid"] = Convert.ToInt64(it["gid"]);
        w["fav"] = Convert.ToInt64(it["fav"]);
        w["sender"] = GetStr(it, "sender");
        w["dev"] = GetStr(it, "dev");
        w["device"] = GetStr(it, "device");
        w["created_at"] = GetStr(it, "at");
        return w;
    }

    /* ---------------- 存取 ---------------- */

    static void Load()
    {
        try
        {
            if (!File.Exists(DbPath)) return;
            Dictionary<string, object> raw = Ser.DeserializeObject(File.ReadAllText(DbPath, Encoding.UTF8)) as Dictionary<string, object>;
            if (raw == null) return;
            if (raw.ContainsKey("items") && raw["items"] is object[]) Items = new List<object>((object[])raw["items"]);
            if (raw.ContainsKey("groups") && raw["groups"] is object[]) Groups = new List<object>((object[])raw["groups"]);
            if (raw.ContainsKey("settings") && raw["settings"] is Dictionary<string, object>) Settings = (Dictionary<string, object>)raw["settings"];
            if (raw.ContainsKey("seq")) Seq = Convert.ToInt64(raw["seq"]);
            if (raw.ContainsKey("gseq")) GSeq = Convert.ToInt64(raw["gseq"]);
            foreach (object o in Items) Seq = Math.Max(Seq, Convert.ToInt64(((Dictionary<string, object>)o)["id"]));
            foreach (object o in Groups) GSeq = Math.Max(GSeq, Convert.ToInt64(((Dictionary<string, object>)o)["id"]));
        }
        catch { }
    }

    static void Save()
    {
        try
        {
            Dictionary<string, object> all = new Dictionary<string, object>();
            all["seq"] = Seq;
            all["gseq"] = GSeq;
            all["settings"] = Settings;
            all["items"] = Items;
            all["groups"] = Groups;
            string body = Ser.Serialize(all);
            string tmp = DbPath + ".tmp";
            File.WriteAllText(tmp, body, new UTF8Encoding(false));
            if (File.Exists(DbPath))
            {
                string bak = DbPath + ".bak";
                try { File.Copy(DbPath, bak, true); } catch { }
                File.Delete(DbPath);
            }
            File.Move(tmp, DbPath);
        }
        catch (Exception e) { Console.WriteLine("[store] 写入失败 " + e.Message); }
    }

    /* ---------------- 网络辅助 ---------------- */

    static byte[] ReadBody(Reader rd, Dictionary<string, string> headers, long limit)
    {
        long len;
        if (!long.TryParse(Header(headers, "content-length"), out len) || len <= 0) return new byte[0];
        if (len > limit) throw new Exception("请求过大");
        MemoryStream ms = new MemoryStream();
        byte[] buf = new byte[65536];
        long got = 0;
        while (got < len)
        {
            int n = rd.Read(buf, 0, (int)Math.Min(buf.Length, len - got));
            if (n <= 0) break;
            ms.Write(buf, 0, n);
            got += n;
        }
        return ms.ToArray();
    }

    static void SendJson(NetworkStream s, int code, Dictionary<string, object> obj)
    {
        byte[] body = Encoding.UTF8.GetBytes(Ser.Serialize(obj));
        Dictionary<string, string> h = new Dictionary<string, string>();
        h["Content-Type"] = "application/json; charset=utf-8";
        h["Cache-Control"] = "no-store";
        SendRaw(s, code, Reason(code), body, h, false);
    }

    static void SendRaw(NetworkStream s, int code, string reason, byte[] body, Dictionary<string, string> headers, bool head)
    {
        StringBuilder sb = new StringBuilder();
        sb.Append("HTTP/1.1 ").Append(code).Append(' ').Append(reason).Append("\r\n");
        foreach (KeyValuePair<string, string> kv in headers) sb.Append(kv.Key).Append(": ").Append(kv.Value).Append("\r\n");
        sb.Append("Content-Length: ").Append(body.Length).Append("\r\n");
        sb.Append("Connection: close\r\n\r\n");
        byte[] headBytes = Encoding.UTF8.GetBytes(sb.ToString());
        s.Write(headBytes, 0, headBytes.Length);
        if (!head && body.Length > 0) s.Write(body, 0, body.Length);
        s.Flush();
    }

    static void SendFile(NetworkStream s, string full, string ctype, bool head, string cache)
    {
        FileInfo fi = new FileInfo(full);
        StringBuilder sb = new StringBuilder();
        sb.Append("HTTP/1.1 200 OK\r\n");
        sb.Append("Content-Type: ").Append(ctype).Append("\r\n");
        sb.Append("Content-Length: ").Append(fi.Length).Append("\r\n");
        sb.Append("Cache-Control: ").Append(cache).Append("\r\n");
        sb.Append("Connection: close\r\n\r\n");
        byte[] headBytes = Encoding.UTF8.GetBytes(sb.ToString());
        s.Write(headBytes, 0, headBytes.Length);
        if (!head)
        {
            using (FileStream fs = new FileStream(full, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                byte[] buf = new byte[65536];
                int n;
                while ((n = fs.Read(buf, 0, buf.Length)) > 0) s.Write(buf, 0, n);
            }
        }
        s.Flush();
    }

    static string Reason(int code)
    {
        if (code == 200) return "OK";
        if (code == 400) return "Bad Request";
        if (code == 403) return "Forbidden";
        if (code == 404) return "Not Found";
        if (code == 405) return "Method Not Allowed";
        if (code == 413) return "Payload Too Large";
        return "Error";
    }

    static string MimeOf(string ext)
    {
        switch (ext)
        {
            case ".html": return "text/html; charset=utf-8";
            case ".js": case ".mjs": return "text/javascript; charset=utf-8";
            case ".css": return "text/css; charset=utf-8";
            case ".json": case ".map": return "application/json; charset=utf-8";
            case ".svg": return "image/svg+xml";
            case ".png": return "image/png";
            case ".jpg": case ".jpeg": return "image/jpeg";
            case ".webp": return "image/webp";
            case ".gif": return "image/gif";
            case ".bmp": return "image/bmp";
            case ".heic": return "image/heic";
            case ".ico": return "image/x-icon";
            case ".pdf": return "application/pdf";
            case ".txt": case ".md": return "text/plain; charset=utf-8";
            case ".csv": return "text/csv; charset=utf-8";
            case ".zip": return "application/zip";
            case ".7z": return "application/x-7z-compressed";
            case ".rar": return "application/vnd.rar";
            case ".gz": return "application/gzip";
            case ".mp4": return "video/mp4";
            case ".mov": return "video/quicktime";
            case ".webm": return "video/webm";
            case ".mp3": return "audio/mpeg";
            case ".m4a": return "audio/mp4";
            case ".wav": return "audio/wav";
            case ".doc": return "application/msword";
            case ".docx": return "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
            case ".xls": return "application/vnd.ms-excel";
            case ".xlsx": return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
            case ".ppt": return "application/vnd.ms-powerpoint";
            case ".pptx": return "application/vnd.openxmlformats-officedocument.presentationml.presentation";
            case ".apk": return "application/vnd.android.package-archive";
            case ".woff2": return "font/woff2";
            case ".wasm": return "application/wasm";
            default: return "application/octet-stream";
        }
    }

    /* ---------------- 小工具 ---------------- */

    static string NowStr()
    {
        DateTime d = DateTime.Now;
        return string.Format("{0}-{1}-{2} {3}:{4}:{5}", d.Year, Pad(d.Month), Pad(d.Day), Pad(d.Hour), Pad(d.Minute), Pad(d.Second));
    }

    static string Pad(int n) { return n < 10 ? "0" + n : n.ToString(); }

    static string Header(Dictionary<string, string> h, string key)
    {
        string v;
        return h.TryGetValue(key, out v) ? v : "";
    }

    static string ClientIp(NetworkStream s) { return ""; }

    static string UrlDecode(string s)
    {
        if (string.IsNullOrEmpty(s)) return "";
        try { return Uri.UnescapeDataString(s); }
        catch { return s; }
    }

    static string QueryGet(string query, string key)
    {
        if (string.IsNullOrEmpty(query)) return null;
        foreach (string pair in query.Split('&'))
        {
            int eq = pair.IndexOf('=');
            string k = eq >= 0 ? pair.Substring(0, eq) : pair;
            if (k == key) return eq >= 0 ? UrlDecode(pair.Substring(eq + 1)) : "";
        }
        return null;
    }

    static string FirstNonEmpty(string a, string b) { return string.IsNullOrEmpty(a) ? b : a; }

    static string GetStr(Dictionary<string, object> d, string key)
    {
        object v;
        if (d == null || !d.TryGetValue(key, out v) || v == null) return "";
        return Convert.ToString(v);
    }

    static string Str(Dictionary<string, object> d, string key)
    {
        object v;
        if (d == null || !d.TryGetValue(key, out v) || v == null) return "";
        return Convert.ToString(v);
    }

    static long GetLong(Dictionary<string, object> d, string key, long def)
    {
        object v;
        if (d == null || !d.TryGetValue(key, out v) || v == null) return def;
        try { return Convert.ToInt64(v); }
        catch { return def; }
    }

    static bool Truthy(Dictionary<string, object> d, string key)
    {
        object v;
        if (d == null || !d.TryGetValue(key, out v) || v == null) return false;
        if (v is bool) return (bool)v;
        if (v is string)
        {
            string sv = (string)v;
            return sv.Length > 0 && sv != "0" && sv.ToLowerInvariant() != "false";
        }
        try { return Convert.ToInt64(v) != 0; }
        catch { return false; }
    }

    static bool Truthy(Dictionary<string, object> d, string key, bool def) { return d.ContainsKey(key) ? Truthy(d, key) : def; }

    static string Trim(string s, int max)
    {
        if (s == null) return "";
        s = s.Trim();
        return s.Length > max ? s.Substring(0, max) : s;
    }

    static List<long> Ids(Dictionary<string, object> p)
    {
        List<long> list = new List<long>();
        object v;
        if (p.TryGetValue("ids", out v) && v is object[])
        {
            foreach (object o in (object[])v)
            {
                try { list.Add(Convert.ToInt64(o)); }
                catch { }
            }
        }
        else if (p.TryGetValue("id", out v) && v != null)
        {
            try { list.Add(Convert.ToInt64(v)); }
            catch { }
        }
        return list;
    }

    static Dictionary<string, object> Map(params object[] kv)
    {
        Dictionary<string, object> d = new Dictionary<string, object>();
        for (int i = 0; i + 1 < kv.Length; i += 2) d[Convert.ToString(kv[i])] = kv[i + 1];
        return d;
    }

    static Dictionary<string, object> Map2(params object[] kv) { return Map(kv); }

    /* ---------------- 裸 TCP 上的按行读取 ---------------- */

    class Reader
    {
        readonly Stream inner;
        readonly byte[] buf = new byte[8192];
        int pos = 0, len = 0;

        public Reader(Stream s) { inner = s; }

        int Fill()
        {
            len = inner.Read(buf, 0, buf.Length);
            pos = 0;
            return len;
        }

        public string ReadLine()
        {
            StringBuilder sb = new StringBuilder();
            while (true)
            {
                if (pos >= len)
                {
                    if (Fill() <= 0) return sb.Length > 0 ? sb.ToString() : null;
                }
                byte b = buf[pos++];
                if (b == (byte)'\n')
                {
                    string s = sb.ToString();
                    return s.EndsWith("\r") ? s.Substring(0, s.Length - 1) : s;
                }
                sb.Append((char)b);
            }
        }

        public int Read(byte[] dst, int off, int count)
        {
            if (pos < len)
            {
                int n = Math.Min(count, len - pos);
                Array.Copy(buf, pos, dst, off, n);
                pos += n;
                return n;
            }
            return inner.Read(dst, off, count);
        }
    }
}
