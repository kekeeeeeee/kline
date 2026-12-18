@echo off
REM ============================================================
REM  A股智能分析系统 启动器
REM
REM  本机需要绕过的两个环境问题：
REM   1. Windows 系统开着代理 127.0.0.1:7897，国内数据源会被劫持
REM      -> 用 NO_PROXY 让 eastmoney/sina/gtimg 直连
REM   2. CrewAI 默认往 %LocalAppData%\CrewAI 建库，沙箱/权限不足会报
REM      PermissionError -> 改用 CREWAI_STORAGE_DIR 指到工作区
REM ============================================================
setlocal
chcp 65001 >nul

set "HERE=%~dp0"
set "PROJ=%HERE%"
set "PY=%PROJ%.venv\Scripts\python.exe"

REM --- 国内数据源绕过代理 ---
set "NO_PROXY=eastmoney.com,push2.eastmoney.com,sina.com.cn,sinaimg.cn,gtimg.cn,qq.com,localhost,127.0.0.1,::1"
set "no_proxy=%NO_PROXY%"

REM --- CrewAI 数据目录（放在项目根目录内，自包含） ---
if not defined CREWAI_STORAGE_DIR set "CREWAI_STORAGE_DIR=%HERE%..\.crewai-data"
REM CrewAI 认证 token 读 LOCALAPPDATA，默认位置可能无写权限 -> 指到项目内
if not defined CREWAI_LOCALAPPDATA set "CREWAI_LOCALAPPDATA=%HERE%..\.appdata-local"
set "LOCALAPPDATA=%CREWAI_LOCALAPPDATA%"
if not exist "%LOCALAPPDATA%" mkdir "%LOCALAPPDATA%" >nul 2>&1

REM --- 让 src 下的 tools/ 可导入 ---
set "PYTHONPATH=%PROJ%src\a_stock_analysis"

if not exist "%PY%" (
  echo [错误] 找不到虚拟环境：%PY%
  echo 请先在 %PROJ% 下执行： uv sync
  exit /b 1
)

cd /d "%PROJ%src\a_stock_analysis"
"%PY%" -X utf8 main.py %*
