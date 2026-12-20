$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$pidFile = Join-Path $Root '.wrangler\preview-server.pid'

if (Test-Path -LiteralPath $pidFile) {
  $rawPid = (Get-Content -LiteralPath $pidFile -Raw).Trim()
  if ($rawPid -match '^\d+$') {
    Stop-Process -Id ([int]$rawPid) -Force -ErrorAction SilentlyContinue
  }
  Remove-Item -LiteralPath $pidFile -Force -ErrorAction SilentlyContinue
}

# 兜底清理监听 127.0.0.1:8787 的本地 Wrangler/workerd 进程
Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue
}

Write-Output 'Kline 本地看盘服务已停止。'
