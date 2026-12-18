@echo off
setlocal
chcp 65001 >nul

set "HERE=%~dp0"
set "PROJ=%HERE%"
set "PY=%PROJ%.venv\Scripts\python.exe"

set "NO_PROXY=eastmoney.com,push2.eastmoney.com,push2his.eastmoney.com,sina.com.cn,sinaimg.cn,gtimg.cn,qq.com,proxy.finance.qq.com,cls.cn,x-quote.cls.cn,localhost,127.0.0.1,::1"
set "no_proxy=%NO_PROXY%"

if not defined CREWAI_STORAGE_DIR set "CREWAI_STORAGE_DIR=%HERE%..\.crewai-data"
if not defined CREWAI_LOCALAPPDATA set "CREWAI_LOCALAPPDATA=%HERE%..\.appdata-local"
set "LOCALAPPDATA=%CREWAI_LOCALAPPDATA%"
if not exist "%LOCALAPPDATA%" mkdir "%LOCALAPPDATA%" >nul 2>&1

set "PYTHONPATH=%PROJ%src\a_stock_analysis"

if not exist "%PY%" (
  echo [ERROR] Virtualenv not found: %PY%
  echo Please run: uv sync
  exit /b 1
)

cd /d "%PROJ%src\a_stock_analysis"
"%PY%" -X utf8 web_app.py %*
