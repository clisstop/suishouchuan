@echo off
chcp 936 >nul
title 随手传 - 手机发 电脑收
cd /d "%~dp0"
if not exist node_modules (
  echo [1/3] 首次运行，安装依赖...
  call npm install --no-fund --no-audit
)
echo [2/3] 构建前端...
call npm run build
echo [3/3] 启动服务...
node server/index.js --port 8899
echo.
echo 服务已停止
pause