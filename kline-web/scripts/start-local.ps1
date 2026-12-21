param(
  [switch]$NoBrowser,
  [switch]$SkipPull
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.UTF8Encoding]::new()

# 兜底注入 D 盘 Node.js 与 Git 路径（避免未重启资源管理器时双击找不到命令）
foreach ($dir in @('D:\Programs\nodejs', 'D:\Programs\Git\cmd')) {
  if ((Test-Path -LiteralPath $dir) -and ($env:Path -notlike "*$dir*")) {
    $env:Path = "$dir;$env:Path"
  }
}

# 直连国内公开行情域名，避免本机系统代理劫持
$env:NO_PROXY = 'eastmoney.com,sina.com.cn,gtimg.cn,qq.com,localhost,127.0.0.1'
$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$RepoRoot = (Resolve-Path (Join-Path $Root '..')).Path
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

function Get-RepoCommit([string]$GitExe) {
  if (-not $GitExe -or -not (Test-Path -LiteralPath (Join-Path $RepoRoot '.git'))) { return '' }
  try {
    $sha = (& $GitExe -C $RepoRoot rev-parse HEAD 2>$null)
    if ($LASTEXITCODE -eq 0 -and $sha) { return ([string]$sha).Trim() }
  } catch {}
  return ''
}

try {
  $nodeCmd = Get-Command node.exe -ErrorAction Stop
  $node = $nodeCmd.Source
  $npm = (Get-Command npm.cmd -ErrorAction Stop).Source
  $gitCmd = Get-Command git.exe -ErrorAction SilentlyContinue
  $git = if ($gitCmd) { $gitCmd.Source } else { '' }

  $beforeCommit = Get-RepoCommit $git
  $afterCommit = $beforeCommit
  $codeUpdated = $false
  $depsChanged = $false

  # 1. 自动检查并快进拉取 GitHub main 最新代码（仅在 main 分支且工作区干净时执行，不覆盖本地未提交修改）
  if (-not $SkipPull -and $git -and (Test-Path -LiteralPath (Join-Path $RepoRoot '.git'))) {
    $gitLog = Join-Path $logDir 'startup-git.log'
    try {
      $branch = (& $git -C $RepoRoot branch --show-current 2>$null)
      $dirty = (& $git -C $RepoRoot status --porcelain 2>$null)
      if (([string]$branch).Trim() -eq 'main' -and -not $dirty) {
        $netArgs = @()
        $proxyCfg = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction SilentlyContinue
        if ($proxyCfg.ProxyEnable -eq 1 -and $proxyCfg.ProxyServer -match '^(?:https?://)?[^;\s@=]+:\d+$') {
          $proxy = $proxyCfg.ProxyServer
          if ($proxy -notmatch '^https?://') { $proxy = "http://$proxy" }
          $netArgs = @('-c', "http.proxy=$proxy", '-c', "https.proxy=$proxy")
        }
        $prevEA = $ErrorActionPreference
        $ErrorActionPreference = 'Continue'
        & $git -C $RepoRoot @netArgs pull --ff-only --no-autostash origin main *> $gitLog
        $pullCode = $LASTEXITCODE
        $ErrorActionPreference = $prevEA
        if ($pullCode -eq 0) {
          $afterCommit = Get-RepoCommit $git
          if ($beforeCommit -and $afterCommit -and $beforeCommit -ne $afterCommit) {
            $codeUpdated = $true
            $changedFiles = (& $git -C $RepoRoot diff --name-only $beforeCommit $afterCommit 2>$null) -join "`n"
            if ($changedFiles -match 'kline-web/package-lock\.json') {
              $depsChanged = $true
            }
            # 若桌面图标源文件有更新，顺带静默刷新桌面快捷方式图标
            if ($changedFiles -match 'kline-web/assets/kline\.ico') {
              $iconScript = Join-Path $Root 'scripts\install-desktop.ps1'
              if (Test-Path -LiteralPath $iconScript) {
                try { & $iconScript *> (Join-Path $logDir 'startup-icon.log') } catch {}
              }
            }
          }
        }
      } else {
        Set-Content -LiteralPath $gitLog -Value '跳过自动拉取：当前不在 main 分支或工作区有未提交改动。' -Encoding UTF8
      }
    } catch {
      # 离线或代理不可达时不阻断本地看盘启动
      try { Set-Content -LiteralPath $gitLog -Value ("自动拉取跳过：" + $_.Exception.Message) -Encoding UTF8 } catch {}
    }
  }

  # 2. 若依赖变化或 node_modules 缺失，自动同步安装依赖
  $wrangler = Join-Path $Root 'node_modules\wrangler\bin\wrangler.js'
  if ($depsChanged -or -not (Test-Path -LiteralPath $wrangler)) {
    $npmLog = Join-Path $logDir 'startup-npm.log'
    $prevEA = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $npm ci *> $npmLog
    $npmCode = $LASTEXITCODE
    $ErrorActionPreference = $prevEA
    if ($npmCode -ne 0) { throw '依赖自动同步失败，请查看 .wrangler\startup-npm.log' }
  }
  if (-not (Test-Path -LiteralPath $wrangler)) {
    throw '未找到已安装的 Wrangler 依赖，请在 kline-web 目录运行 npm ci。'
  }

  # 3. 检查是否需要重建与重启（服务未运行，或代码提交号相对当前运行版本已更新）
  $commitMarker = Join-Path $logDir 'running-commit.txt'
  $runningCommit = if (Test-Path -LiteralPath $commitMarker) { (Get-Content -LiteralPath $commitMarker -Raw -ErrorAction SilentlyContinue).Trim() } else { '' }
  $isRunning = Test-KlineReady
  $needsRestart = (-not $isRunning) -or $codeUpdated -or ($afterCommit -and $runningCommit -and $afterCommit -ne $runningCommit)

  if ($needsRestart) {
    if ($isRunning) {
      $stopScript = Join-Path $Root 'scripts\stop-local.ps1'
      if (Test-Path -LiteralPath $stopScript) {
        try { & $stopScript *> $null } catch {}
        Start-Sleep -Milliseconds 500
      }
    }

    if (-not (Test-Path -LiteralPath (Join-Path $Root '.dev.vars'))) {
      $prevEA = $ErrorActionPreference
      $ErrorActionPreference = 'Continue'
      & $node (Join-Path $Root 'scripts\setup-local.mjs') *> (Join-Path $logDir 'startup-setup.log')
      $setupCode = $LASTEXITCODE
      $ErrorActionPreference = $prevEA
      if ($setupCode -ne 0) { throw '本地初始化失败，请查看 .wrangler\startup-setup.log' }
    }

    $buildLog = Join-Path $logDir 'startup-build.log'
    $prevEA = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $npm run build *> $buildLog
    $buildCode = $LASTEXITCODE
    $ErrorActionPreference = $prevEA
    if ($buildCode -ne 0) { throw '前端构建失败，请查看 .wrangler\startup-build.log' }

    # 自动应用所有尚未执行的本地 D1 迁移脚本（如 0002、0003 及后续新增迁移）
    $migrateLog = Join-Path $logDir 'startup-migrate.log'
    $prevEA = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $node $wrangler d1 migrations apply DB --local *> $migrateLog
    $migrateCode = $LASTEXITCODE
    $ErrorActionPreference = $prevEA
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
    if ($afterCommit) {
      Set-Content -LiteralPath $commitMarker -Value $afterCommit -Encoding ASCII
    }
  }

  if (-not (Test-Path -LiteralPath (Join-Path $logDir 'local-viewer.json'))) {
    $prevEA = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    & $node (Join-Path $Root 'scripts\create-local-viewer.mjs') *> (Join-Path $logDir 'startup-viewer.log')
    $ErrorActionPreference = $prevEA
  }
  if (-not $NoBrowser) { Start-Process 'http://127.0.0.1:8787/' }
} catch {
  try { Add-Content -LiteralPath (Join-Path $logDir 'startup-error.log') -Value ((Get-Date -Format o) + ' ' + $_.Exception.Message) -Encoding UTF8 } catch { }
  Show-Failure ($_.Exception.Message + "`n`n项目目录：" + $Root)
  exit 1
}
