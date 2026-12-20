param([switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.UTF8Encoding]::new()
# 兜底注入 D 盘 Node.js 路径（避免刚安装完未重启资源管理器时双击找不到 node）
if ((Test-Path -LiteralPath 'D:\Programs\nodejs') -and ($env:Path -notlike '*D:\Programs\nodejs*')) {
  $env:Path = "D:\Programs\nodejs;$env:Path"
}
# 直连国内公开行情域名，避免本机系统代理劫持
$env:NO_PROXY = 'eastmoney.com,sina.com.cn,gtimg.cn,qq.com,localhost,127.0.0.1'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $Root
$logDir = Join-Path $Root '.wrangler'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Show-Failure([string]$Message) {
  try {
    Add-Type -AssemblyName PresentationFramework
    [System.Windows.MessageBox]::Show($Message, 'Kline 本地看盘启动失败') | Out-Null
  } catch { Write-Error $Message }
}

function Test-KlineReady {
  try {
    $response = Invoke-WebRequest -Uri 'http://127.0.0.1:8787/api/health' -UseBasicParsing -TimeoutSec 2
    if ($response.StatusCode -ne 200) { return $false }
    $health = $response.Content | ConvertFrom-Json
    return ($health.service -eq 'kline-web')
  } catch { return $false }
}

try {
  $nodeCmd = Get-Command node.exe -ErrorAction Stop
  $node = $nodeCmd.Source
  $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
  $wrangler = Join-Path $Root 'node_modules\wrangler\bin\wrangler.js'
  if (-not (Test-Path -LiteralPath $wrangler)) { throw '未找到已安装的 Wrangler 依赖，请在 kline-web 目录运行 npm ci。' }

  if (-not (Test-KlineReady)) {
    if (-not (Test-Path -LiteralPath (Join-Path $Root '.dev.vars'))) {
      $previousErrorAction = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      & $node (Join-Path $Root 'scripts\setup-local.mjs') *> (Join-Path $logDir 'startup-setup.log')
      $setupCode = $LASTEXITCODE
      $ErrorActionPreference = $previousErrorAction
      if ($setupCode -ne 0) { throw '本地初始化失败，请查看 .wrangler\startup-setup.log' }
    }
    $buildLog = Join-Path $logDir 'startup-build.log'
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $npm run build *> $buildLog
    $buildCode = $LASTEXITCODE
    $ErrorActionPreference = $previousErrorAction
    if ($buildCode -ne 0) { throw '前端构建失败，请查看 .wrangler\startup-build.log' }
    $migrateLog = Join-Path $logDir 'startup-migrate.log'
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $node $wrangler d1 migrations apply DB --local *> $migrateLog
    $migrateCode = $LASTEXITCODE
    $ErrorActionPreference = $previousErrorAction
    if ($migrateCode -ne 0) { throw '本地 D1 迁移失败，请查看 .wrangler\startup-migrate.log' }

    $outLog = Join-Path $logDir 'preview-server.out.log'
    $errLog = Join-Path $logDir 'preview-server.err.log'
    $nodeArgs = '"' + $wrangler + '" dev --ip 127.0.0.1 --port 8787 --local --log-level error'
    $process = Start-Process -FilePath $node -ArgumentList $nodeArgs -WorkingDirectory $Root -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog -PassThru
    Set-Content -LiteralPath (Join-Path $logDir 'preview-server.pid') -Value ([string]$process.Id) -Encoding ASCII
    $ready = $false
    for ($i = 0; $i -lt 100; $i++) {
      Start-Sleep -Milliseconds 500
      if (Test-KlineReady) { $ready = $true; break }
      if ($process.HasExited) { break }
    }
    if (-not $ready) { throw '本地 Worker 未能在 50 秒内就绪。请查看 .wrangler\preview-server.out.log 与 preview-server.err.log。' }
  }

  if (-not (Test-Path -LiteralPath (Join-Path $logDir 'local-viewer.json'))) {
    $previousErrorAction = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $node (Join-Path $Root 'scripts\create-local-viewer.mjs') *> (Join-Path $logDir 'startup-viewer.log')
    $ErrorActionPreference = $previousErrorAction
  }
  if (-not $NoBrowser) { Start-Process 'http://127.0.0.1:8787/' }
} catch {
  try { Add-Content -LiteralPath (Join-Path $logDir 'startup-error.log') -Value ((Get-Date -Format o) + ' ' + $_.Exception.Message) -Encoding UTF8 } catch { }
  Show-Failure ($_.Exception.Message + "`n`n项目目录：" + $Root)
  exit 1
}
