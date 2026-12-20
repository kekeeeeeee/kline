$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$target = (Get-Item -LiteralPath (Join-Path $root '启动Kline本地预览.cmd')).FullName
$source = Get-Item -LiteralPath (Join-Path $root 'assets\kline.ico')
$desktop = [Environment]::GetFolderPath('DesktopDirectory')
$linkPath = Join-Path $desktop 'Kline 本地看盘.lnk'
$shell = New-Object -ComObject WScript.Shell
$existing = Test-Path -LiteralPath $linkPath
$link = $shell.CreateShortcut($linkPath)
if ($existing -and $link.TargetPath -ne $target) {
  throw '桌面已有同名快捷方式指向其他程序，未覆盖。请先确认并重命名该快捷方式。'
}

# 资源管理器按图标路径和索引缓存。源图更新后换一个文件名，而非清空全系统缓存。
$cache = Join-Path $source.DirectoryName 'desktop.local'
[void][IO.Directory]::CreateDirectory($cache)
$icon = Join-Path $cache ('kline-{0}.ico' -f $source.LastWriteTimeUtc.Ticks)
Copy-Item -LiteralPath $source.FullName -Destination $icon -Force
if (-not $existing) {
  $link.TargetPath = $target
  $link.WorkingDirectory = $root
  $link.WindowStyle = 7
  $link.Description = '启动 Kline 本地看盘与复盘终端'
}
$link.IconLocation = "$icon,0"
$link.Save()
$check = $shell.CreateShortcut($linkPath)
if ($check.IconLocation -ne "$icon,0" -or $check.TargetPath -ne $target) {
  throw '快捷方式保存后校验失败，请确认桌面路径。'
}

# 仅通知 Windows 更新这一项；不终止资源管理器或改动其他快捷方式。
if (-not ('Kline.Shortcut' -as [type])) {
  Add-Type -Namespace Kline -Name Shortcut -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode, ExactSpelling = true)]
public static extern void SHChangeNotify(int eventId, uint flags, string path, System.IntPtr extra);
'@
}
$eventId = if ($existing) { 0x2000 } else { 0x0002 } # 更新或创建文件
[Kline.Shortcut]::SHChangeNotify($eventId, 0x1005, $linkPath, [IntPtr]::Zero) # 宽字符路径，同步发送
Write-Output "桌面快捷方式已更新：$linkPath"
