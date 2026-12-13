# 编译 随手传.exe —— 把 web 目录整个打包进 exe，产出单个文件
# 由 build.bat 调用：build.bat 会自己找 powershell

Set-Location -LiteralPath $PSScriptRoot

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) {
    Write-Host '找不到 .NET Framework 自带的 C# 编译器，这台系统可能没装 4.x' -ForegroundColor Red
    exit 1
}

$webDir = Join-Path $PSScriptRoot 'web'
if (-not (Test-Path (Join-Path $webDir 'index.html'))) {
    Write-Host 'web 目录里没有 index.html，先把前端 dist 拷进 web' -ForegroundColor Red
    exit 1
}

# 资源名：web__assets__m-xxxx.js（__ 代替目录分隔符）
$lines = New-Object System.Collections.Generic.List[string]
$lines.Add('/nologo')
$lines.Add('/platform:anycpu')
$lines.Add('/optimize+')
$lines.Add('/r:System.dll')
$lines.Add('/r:System.Core.dll')
$lines.Add('/r:System.Web.Extensions.dll')
$lines.Add('/r:System.Windows.Forms.dll')
$lines.Add('/r:System.Drawing.dll')

$files = Get-ChildItem -LiteralPath $webDir -Recurse -File
$total = 0
foreach ($f in $files) {
    $rel = $f.FullName.Substring($webDir.Length + 1).Replace('\', '__')
    $lines.Add(('/resource:"{0}",web__{1}' -f $f.FullName, $rel))
    $total += $f.Length
}
$lines.Add('"src\Program.cs"')

Write-Host ("内嵌前端 {0} 个文件，共 {1:N0} 字节" -f $files.Count, $total)

$rsp = Join-Path $PSScriptRoot 'build.rsp'
$enc = New-Object System.Text.UTF8Encoding($true)

function Build-Exe($target, $outName) {
    $all = New-Object System.Collections.Generic.List[string]
    $all.Add('/target:' + $target)
    $all.Add(('/out:"{0}"' -f $outName))
    foreach ($l in $lines) { $all.Add($l) }
    [System.IO.File]::WriteAllLines($rsp, $all, $enc)
    Write-Host ('编译 {0} …' -f $outName)
    & $csc ('@' + $rsp)
    return $LASTEXITCODE
}

$tmpA = '随手传_new.exe'
$tmpB = '随手传-debug_new.exe'
if (Build-Exe 'winexe' $tmpA) { Write-Host '编译失败' -ForegroundColor Red; Remove-Item -LiteralPath $rsp -ErrorAction SilentlyContinue; exit 1 }
if (Build-Exe 'exe'    $tmpB) { Write-Host '编译失败' -ForegroundColor Red; Remove-Item -LiteralPath $rsp -ErrorAction SilentlyContinue; exit 1 }
Remove-Item -LiteralPath $rsp -ErrorAction SilentlyContinue

Move-Item -LiteralPath $tmpA -Destination '随手传.exe' -Force
Move-Item -LiteralPath $tmpB -Destination '随手传-debug.exe' -Force

Write-Host ''
foreach ($n in @('随手传.exe', '随手传-debug.exe')) {
    $f = Get-Item -LiteralPath (Join-Path $PSScriptRoot $n)
    Write-Host ('  {0,-18} {1,10:N0} 字节' -f $n, $f.Length)
}
Write-Host ''
Write-Host '完成：随手传.exe 是单个文件，可以直接发给别人，不需要 web 目录。'
exit 0