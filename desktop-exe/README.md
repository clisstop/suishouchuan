# 单文件 exe 版（C#）

把整个服务端用 C# 重写，编译成**一个 exe**，靠 Windows 自带的 .NET Framework 4.x 跑。
不用 Node、不用装运行时、不用带 web 目录——前端页面在编译时被打进 exe 里。

当前产物：`随手传.exe`，986,624 字节（约 963 KB），单文件，双击即用。

成品只发布在 [Releases](../../releases)，仓库里不放 exe（二进制入库会让仓库越来越重，而且删不掉）。下面「自己编译」可以随时复现。

## 用法

1. 双击 `随手传.exe`，右下角托盘出现图标，浏览器自动打开 `http://127.0.0.1:8899/`
2. 手机连同一个 WiFi，打开页面左上角显示的手机地址（形如 `http://192.168.1.100:8899/m`）
3. 停服务：右键托盘图标 →「退出（停止服务）」

托盘右键还有「打开电脑端页面」「复制手机地址」「打开数据目录」；双击托盘 = 打开页面。
重复双击 exe 不会起第二个实例，只会把浏览器指过去。

```
随手传.exe --port 9000     指定端口（被占会自动往后找 8900、8901……）
随手传.exe --no-open       启动后不自动开浏览器
随手传.exe --no-tray       不显示托盘图标（只能任务管理器结束）
```

## 数据放哪

- 默认 exe 同目录的 `data\`：`db.json`、`img\`、`port.txt`、`client.log`、`error.log`
- 目录不可写（只读目录、部分 U 盘）时自动退到 `%LOCALAPPDATA%\随手传\data`
- `data\` 整个拷走就是完整备份

## 自己编译

只要 Windows 自带的 C# 编译器，不需要 Visual Studio、不需要 .NET SDK：

```bat
:: 1. 在仓库根目录构建前端
npm run build

:: 2. 把 dist 拷成 desktop-exe\web（编译时会被内嵌进 exe）
xcopy /E /I /Y dist desktop-exe\web

:: 3. 编译
cd desktop-exe
build.bat
```

`build.bat` 会调 `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`，生成：

- `随手传.exe` —— 无窗口（winexe），双击即用
- `随手传-debug.exe` —— 带控制台，出问题看日志

源码刻意避开字符串插值、`?.`、表达式体成员等新语法，因为那个编译器只认 C# 5。

## 实现要点

- **不用 HttpListener**：`http://+:port/` 需要 URL ACL / 管理员权限，违背「双击即用」。改用 `TcpListener` + 手写最小 HTTP/1.1 解析（按行读头、按 Content-Length 精确读体、响应一律 `Connection: close`）
- **流式写盘**：`/api/upload` 按块写到文件流，500MB 也不吃内存
- **JSON**：`System.Web.Script.Serialization.JavaScriptSerializer`，数据结构与 Node 版 `db.json` 完全同构，两边数据可以互换
- **原子写**：`db.json` 先写 `.tmp` 再替换，替换前留一份 `.bak`
- **托盘**：`NotifyIcon` + `ApplicationContext` 消息循环，HTTP 收连接跑在后台线程
- **单实例**：命名 Mutex；已在运行时读 `data\port.txt` 把浏览器指过去，不抢端口

## 环境要求

- Windows 7 SP1 及以上 + .NET Framework 4.x
- Win10 1903+ / Win11 自带 4.8，开箱即用
- 极老或精简系统缺 .NET 时，装一个 4.8 运行时即可（约 60 MB，一次性）
