$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.UTF8Encoding]::new()

# 兜底注入 D 盘 Node.js 路径
if ((Test-Path -LiteralPath 'D:\Programs\nodejs') -and ($env:Path -notlike '*D:\Programs\nodejs*')) {
  $env:Path = "D:\Programs\nodejs;$env:Path"
}

$Root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location -LiteralPath $Root

$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$npx = (Get-Command npx.cmd -ErrorAction Stop).Source

Write-Output '==> 1/5 检查 Cloudflare 登录态'
$prevEA = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
$whoOut = (& $npx wrangler whoami 2>&1 | Out-String)
$whoCode = $LASTEXITCODE
$ErrorActionPreference = $prevEA
if ($whoCode -ne 0 -or $whoOut -match 'not authenticated') {
  throw '当前本机未登录 Cloudflare。请先运行 npx wrangler login，或配置 GitHub Actions Secrets 自动同步。'
}

Write-Output '==> 2/5 执行类型检查、单测与前端生产构建'
& $npm run typecheck; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $npm test; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& $npm run build; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Output '==> 3/5 应用远端 D1 增量迁移（幂等）'
& $npx wrangler d1 migrations apply DB --remote
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Output '==> 4/5 发布到 Cloudflare Workers (https://kline.loc.cc)'
& $npx wrangler deploy
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

Write-Output '==> 5/5 线上健康检查'
$ok = $false
for ($i = 1; $i -le 5; $i++) {
  try {
    $res = Invoke-RestMethod -Uri 'https://kline.loc.cc/api/health' -TimeoutSec 8
    if ($res.ok -eq $true -and $res.service -eq 'kline-web') {
      Write-Output ("线上健康检查通过：" + ($res | ConvertTo-Json -Compress))
      $ok = $true
      break
    }
  } catch {
    Start-Sleep -Seconds 2
  }
}
if (-not $ok) {
  throw '部署已完成，但 https://kline.loc.cc/api/health 暂未返回预期响应，请检查 Cloudflare Worker 日志。'
}
