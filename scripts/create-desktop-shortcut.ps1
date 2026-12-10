param(
  [string]$ProjectRoot = '',
  [string]$WorktreeFallback = '',
  [string]$ShortcutName = '旅途手记 · 本地审核启动.lnk',
  [string]$DesktopDir = ''
)

$ErrorActionPreference = 'Stop'

$ScriptDir = $PSScriptRoot
if (-not $ProjectRoot) {
  $ProjectRoot = Split-Path -Parent $ScriptDir
}
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path

if (-not $DesktopDir) {
  $DesktopDir = [Environment]::GetFolderPath('Desktop')
}
if (-not $DesktopDir -or -not (Test-Path -LiteralPath $DesktopDir)) {
  throw "无法定位桌面目录: $DesktopDir"
}

$psExe = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
if (-not (Test-Path -LiteralPath $psExe)) {
  $psCmd = Get-Command powershell.exe -ErrorAction SilentlyContinue
  if (-not $psCmd) {
    throw '未找到 Windows PowerShell (powershell.exe)。'
  }
  $psExe = $psCmd.Source
}

$primaryScript = Join-Path $ProjectRoot 'scripts\local-review.ps1'
$iconInRoot = Join-Path $ProjectRoot 'scripts\lvtushouji-review.ico'
$iconInScriptDir = Join-Path $ScriptDir 'lvtushouji-review.ico'
$iconPath = if (Test-Path -LiteralPath $iconInRoot) {
  $iconInRoot
} elseif (Test-Path -LiteralPath $iconInScriptDir) {
  $iconInScriptDir
} else {
  ''
}

if ($WorktreeFallback -and (Test-Path -LiteralPath $WorktreeFallback)) {
  $resolvedFallback = (Resolve-Path -LiteralPath $WorktreeFallback).Path
  $cmdBody = "`$r='$ProjectRoot';`$s=Join-Path `$r 'scripts\local-review.ps1';if(!(Test-Path `$s)){`$s='$resolvedFallback'};& `$s -ProjectRoot `$r"
  $arguments = "-NoProfile -ExecutionPolicy Bypass -Command `"$cmdBody`""
} else {
  if (-not (Test-Path -LiteralPath $primaryScript)) {
    throw "未找到启动脚本: $primaryScript"
  }
  $arguments = "-NoProfile -ExecutionPolicy Bypass -File `"$primaryScript`" -ProjectRoot `"$ProjectRoot`""
}

if (-not $ShortcutName.EndsWith('.lnk', [System.StringComparison]::OrdinalIgnoreCase)) {
  $ShortcutName = "$ShortcutName.lnk"
}
$shortcutPath = Join-Path $DesktopDir $ShortcutName

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $psExe
$shortcut.Arguments = $arguments
$shortcut.WorkingDirectory = $ProjectRoot
$shortcut.WindowStyle = 1
$shortcut.Description = '一键启动旅途手记本地生产预览与上线前安全巡检 (http://127.0.0.1:4173)'
if ($iconPath) {
  $shortcut.IconLocation = "$iconPath,0"
}
$shortcut.Save()

Write-Output "已创建桌面快捷方式: $shortcutPath"
Write-Output "目标命令: $psExe $arguments"
