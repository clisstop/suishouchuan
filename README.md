# 随手传 · 局域网里的「手机发、电脑收」

把手机上的照片、文件、文字，一秒丢到电脑上。**不联网、不登录、不经过任何服务器**——手机和电脑在同一个 WiFi 里，直接怼。

- **单文件 exe**：986 KB，双击即用，自动开浏览器，右下角托盘右键退出。不需要 Node、不需要装运行时
- **零依赖服务端**：Node 只用了内置模块，前端 Vite 两个入口页，`npm start` 就跑
- **手机端可以当聊天用**：发图先出气泡，压缩和上传的百分比直接画在气泡上

> 数据全部躺在本机 `data/` 目录里，拷走就是完整备份；删掉就是清空。

## 一、最省事的用法：单文件 exe

到 [Releases](../../releases) 下载 `suishouchuan-v1.0.0.exe`（约 963 KB），双击。仓库里只放源码，不放二进制。

1. 右下角托盘出现图标，浏览器自动打开 `http://127.0.0.1:8899/`
2. 电脑端页面左上角写着手机地址，形如 `http://192.168.1.100:8899/m`
3. 手机连**同一个 WiFi**，浏览器打开那个地址，就能发了
4. 停服务：右键托盘图标 →「退出（停止服务）」

托盘右键还有「打开电脑端页面」「复制手机地址」「打开数据目录」；双击托盘 = 打开页面。重复双击 exe 不会起第二个实例，只会把浏览器指过去。

要求：Windows 7 SP1 及以上 + .NET Framework 4.x（Win10 1903+ / Win11 自带 4.8，开箱即用）。

命令行参数：

```
随手传.exe --port 9000     指定端口（被占会自动往后找 8900、8901……）
随手传.exe --no-open       启动后不自动开浏览器
随手传.exe --no-tray       不显示托盘图标（只能任务管理器结束）
```

## 二、从源码跑：Node 版

需要 Node 18+。

```bash
npm install
npm start          # 构建前端 + 起服务，等同双击 start.bat
```

窗口里会打印：

```
电脑端 : http://127.0.0.1:8899
手机端 : http://192.168.1.100:8899/m
```

第一次启动 Windows 可能弹「是否允许 Node.js 访问网络」，勾**专用网络**并允许，否则手机连不上。

```bash
npm run dev                                   # 开发模式：Vite 热更新，改前端不用重启
npm run build                                 # 只构建前端到 dist/
npm run server                                # 只起服务（用已构建的 dist）
node server/index.js --port 9000              # 换端口
node server/index.js --code 1234              # 加访问码，手机首次要输一次
node server/index.js --dev                    # 开发模式：手机可删全部、数据写到 data-dev/
```

## 手机上能干什么

- 底部输入框 + 消息列表，新版在下面，像聊天
- 底栏常驻屏幕底部：页面本身不滚动，只有消息列表滚动；高度用 `visualViewport` 实测写进 CSS 变量（地址栏收起、软键盘弹起、横竖屏都会重算）
- 顶部下拉筛选：**自己**（默认）/ **全部**；顶部小标签是本机名字，**点一下能改名**，电脑端按这个名字区分来源
- 粘贴网址自动变链接卡片；`Enter` 发送，`Shift+Enter` 换行
- 点 ＋ 选文件，一次最多 9 个；也支持直接粘贴截图
- **不限类型**：照片、视频、PDF、Word、压缩包、APK 都行，单文件最大 500 MB
- **选的时候不压缩**，几秒钟就能选完；点「发送」之后才开始压，进度画在聊天框里的气泡上
- 压好逐个上传，气泡上从「上传 23%」一路爬到「已上传」，局域网再快也不会从 3% 跳到成功
- 非图片显示成文件卡片：左边扩展名小方块，右边文件名 + 体积
- 图片点开是大图，左右滑动切换，右上角有 **保存** 按钮（长按也不会再弹浏览器自己的菜单）
- 长按消息：保存图片 / 复制文字 / 删除
- 顶部「多选」→ 勾选 → 底部全选 / 删除 / 取消
- 默认只能删自己这台手机传的；别人的在列表里是虚的，删不掉（去电脑删，或让电脑开开发模式）

## 电脑上能干什么

- 左栏：全部 / ★收藏 / 未分组 / 自建分组（带条数），分组悬停 `⋯` 可改名、删除
- 左栏「来源设备」：每台传过的手机一行，点一下只看这台
- 卡片悬停：收藏、复制、移动到分组、删除
- 大图 `←` `→` 切换、`Esc` 关闭
- 右上「批量选择」→ 多选 → 全选 / 收藏 / 移动 / 删除
- 左下「开发模式：手机可删全部」开关
- 顶部搜索按内容 / 来源 / 设备名过滤，`Ctrl+F` 聚焦
- 「导出备份 JSON」导出全部记录（图片在 `data/img`，文件名对应 JSON 里的 `img` 字段）

## 图片压缩：在手机上压，不占电脑 CPU

压缩跑在 **Web Worker** 里（`src/shared/compress.worker.js`），所以点发送的一瞬间气泡就出现了，页面不卡：

| 类型 | 做法 | 实测 |
| --- | --- | --- |
| JPEG | mozjpeg（WASM）q92 重编码，超过 1.4MB 再压一档 q84 | 6.0MB → 1.5MB |
| PNG | oxipng（WASM）无损重编码；仍超 1.6MB 再转 WebP q92 | 3.2MB → 637KB |
| GIF | 原样发送，保住动画 | — |
| 其它 | 原样上传 | — |
| 长边 | 超过 2560 才缩放 | — |
| 小于 380KB | 不折腾，直接发 | — |

- 压完比原图还大就保留原图，不做无意义的劣化
- Worker 起不来（老内核）自动退回主线程压缩，再不行原图直发，不会发不出去
- 想彻底不重编码 JPEG：把 `src/shared/compress.js` 的 `STRICT_LOSSLESS_JPEG` 改成 `true`

## 目录

```
index.html            电脑端入口
m.html                手机端入口
src/pc/               电脑端 JS + CSS
src/mob/              手机端 JS + CSS
src/shared/           接口封装、压缩（compress.js / compress.worker.js）、格式化工具
server/index.js       HTTP 服务（只用 Node 内置模块，零第三方依赖）
server/store.js       JSON 存储 + 文件落盘
desktop-exe/          单文件 exe 版（C# 5，只依赖系统自带 .NET Framework）
  src/Program.cs      约 1300 行：TcpListener + 手写 HTTP/1.1 + 托盘图标
  build.bat / .ps1    编译脚本（把 web/ 整个打进 exe）
  web/                前端（由 dist 拷贝，编译时被内嵌；不建议入库）
.github/workflows/release.yml  推 v* tag 时自动编译 exe 并挂到 Release
data/                 记录与文件（自动生成）
dist/                 前端构建产物（自动生成）
```

## 接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/health` | 存活探测，回 `{ok,rev,time}` |
| GET | `/api/state?view=all&q=&dev=&rev=` | 拉列表；`rev` 没变回 `{unchanged:true}` |
| POST | `/api/upload` | 原始二进制请求体，文件名放 `X-File-Name`，流式写盘，≤500MB |
| POST | `/api/send` | `{kind,text,gid,sender,images:[{name,size}],files:[{name,orig,mime,size}]}` |
| POST | `/api/fav` | `{ids, fav}` |
| POST | `/api/move` | `{ids, gid}` |
| POST | `/api/delete` | `{ids}`，同时删磁盘文件；带设备头的请求受权限限制 |
| POST | `/api/settings` | `{openDelete}`，手机端调用返回 403 |
| POST | `/api/group` | `{action:create/rename/delete, id, name}` |
| GET | `/api/export` | 导出 JSON |
| GET | `/media/<file>` | 图片/文件原文件，按扩展名回 `Content-Type` |

请求头 `X-Device-Id` / `X-Device-Name` 由手机页面自动带上，服务端据此判断「谁发的」「能不能删」。电脑端页面不带这两个头，视为房主，权限全开。

`view` 取值：`all` / `fav` / `ungrouped` / `g:<分组id>`。

## 自己编译那个 exe

只需要 Windows 自带的 C# 编译器，不装 Visual Studio、不装 .NET SDK：

```bat
cd desktop-exe
:: 先把前端构建好并拷进来（exe 会把 web/ 整个内嵌进去）
xcopy /E /I /Y ..\dist web
build.bat
```

`build.bat` 会调 `%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe`（C# 5），生成：

- `随手传.exe` —— 无窗口，双击即用
- `随手传-debug.exe` —— 带控制台，出问题看日志

源码刻意避开了字符串插值、`?.`、表达式体等新语法，因为那个编译器只认 C# 5。

也可以不自己编译：推一个 `v*` tag（`git tag v1.0.1 && git push origin v1.0.1`），GitHub Actions 会在 `windows-latest` 上装依赖、构建前端、跑同一个 `build.ps1`，然后把 `随手传.exe` 挂到对应 Release。工作流在 `.github/workflows/release.yml`。

## 常见问题

**手机打不开？** 先确认在同一个 WiFi（不是一个连 5G 一个连 2.4G 的不同网段），再看 Windows 防火墙有没有拦：放行 Node.js 或 `随手传.exe` 的专用网络访问。

**端口被占？** Node 版会直接报错；exe 版会自动往后找 8900、8901……，实际端口记在 `data/port.txt`，浏览器地址栏也看得到。

**点 ＋ 只能选一张？** 部分手机 WebView 给的文件选择器不带多选。选完还能点预览条上的「再加」继续挑；或换 Chrome / 系统浏览器打开。

**手机底栏被压住 / 多了条留白？** 顶栏 ⚙ 可以手动把底栏上移，设置只存在这台手机。

**exe 双击没反应？** 看 `data/error.log`；如果提示缺 .NET Framework，装一个 4.8 运行时（约 60 MB，一次性）。

## 隐私与安全

- 数据只在本机 `data/`，没有任何外发请求（前端不引 CDN、不引统计脚本）
- 只在局域网可用，公网访问不到；要跨网请自己配内网穿透（frp、tailscale 等），但那样别人也可能扫到，建议加 `--code`
- 手机端默认只能删自己传的内容

## License

MIT
