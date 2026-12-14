@echo off
setlocal
rem Ohmydesk 外设电量桥接服务：只监听 127.0.0.1
rem 双击运行即可。关闭窗口即停止。
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0battery-bridge.ps1" %*
if errorlevel 1 pause