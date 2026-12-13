param(
  [string]$ProjectRoot = '',
  [int]$Port = 0,
  [switch]$Dev,
  [switch]$ForceBuild,
  [switch]$RunFullChecks,
  [switch]$NoOpen,
  [switch]$VerifyOnly
)

$ErrorActionPreference = 'Stop'

try {
  $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
  [Console]::OutputEncoding = $utf8NoBom
  [Console]::InputEncoding = $utf8NoBom
  $OutputEncoding = $utf8NoBom
} catch {
  # Ignore encoding assignment failures in restricted hosts
}

$ScriptDir = $PSScriptRoot
if (-not $ProjectRoot) {
  $ProjectRoot = Split-Path -Parent $ScriptDir
}
$ProjectRoot = (Resolve-Path -LiteralPath $ProjectRoot).Path

function Resolve-NodePath {
  $cmd = Get-Command node -ErrorAction SilentlyContinue
  if ($cmd -and $cmd.Source) {
    return $cmd.Source
  }
  $candidates = @(
    (Join-Path $env:USERPROFILE 'tools\node-v22-win-x64\node.exe'),
    (Join-Path $env:ProgramFiles 'nodejs\node.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'nodejs\node.exe'),
    (Join-Path $env:LOCALAPPDATA 'Programs\nodejs\node.exe')
  )
  foreach ($candidate in $candidates) {
    if ($candidate -and (Test-Path -LiteralPath $candidate)) {
      $nodeDir = Split-Path -Parent $candidate
      if ($env:PATH -notlike "*$nodeDir*") {
        $env:PATH = "$nodeDir;$env:PATH"
      }
      return $candidate
    }
  }
  throw '未找到 Node.js (node.exe)，请确认已安装 Node.js 22+ 并加入 PATH。'
}

function New-RandomHex64 {
  $bytes = New-Object byte[] 32
  $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    $rng.GetBytes($bytes)
  } finally {
    $rng.Dispose()
  }
  return ([System.BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}

function Ensure-LocalPrerequisites {
  param([string]$Root, [string]$NodeExe)

  $wranglerPath = Join-Path $Root 'wrangler.jsonc'
  if (-not (Test-Path -LiteralPath $wranglerPath)) {
    throw "未找到本地配置文件: $wranglerPath"
  }

  $wranglerRaw = Get-Content -LiteralPath $wranglerPath -Raw -Encoding UTF8
  if ($wranglerRaw -notmatch '"remote"\s*:\s*false') {
    throw '安全校验失败：wrangler.jsonc 必须保持 local-only ("remote": false)。'
  }

  $nodeModules = Join-Path $Root 'node_modules'
  if (-not (Test-Path -LiteralPath $nodeModules)) {
    Write-Host '[准备] 首次运行缺少 node_modules，正在执行 npm install...' -ForegroundColor Yellow
    Push-Location $Root
    try {
      & npm install
      if ($LASTEXITCODE -ne 0) {
        throw "npm install 失败（退出码 $LASTEXITCODE）。"
      }
    } finally {
      Pop-Location
    }
  }

  $devVarsPath = Join-Path $Root '.dev.vars'
  $devVarsExample = Join-Path $Root '.dev.vars.example'
  if (-not (Test-Path -LiteralPath $devVarsPath)) {
    Write-Host '[准备] 未检测到 .dev.vars，正在基于 .dev.vars.example 生成本地安全配置...' -ForegroundColor Yellow
    $sessionSecret = New-RandomHex64
    $setupToken = New-RandomHex64
    if (Test-Path -LiteralPath $devVarsExample) {
      $lines = Get-Content -LiteralPath $devVarsExample -Encoding UTF8
      $out = foreach ($line in $lines) {
        if ($line -match '^SESSION_SECRET=') {
          "SESSION_SECRET=$sessionSecret"
        } elseif ($line -match '^SETUP_TOKEN=') {
          "SETUP_TOKEN=$setupToken"
        } else {
          $line
        }
      }
      [System.IO.File]::WriteAllLines($devVarsPath, [string[]]$out, [System.Text.UTF8Encoding]::new($false))
    } else {
      [System.IO.File]::WriteAllLines(
        $devVarsPath,
        [string[]]@("SESSION_SECRET=$sessionSecret", "SETUP_TOKEN=$setupToken"),
        [System.Text.UTF8Encoding]::new($false)
      )
    }
  }
}

function Get-GitHeadSha {
  param([string]$Root)
  try {
    $git = Get-Command git -ErrorAction SilentlyContinue
    if (-not $git) { return '' }
    $sha = (& git -C $Root rev-parse HEAD 2>$null | Select-Object -First 1)
    if ($LASTEXITCODE -eq 0 -and $sha) {
      return $sha.Trim()
    }
  } catch {
    # ignore git probe errors
  }
  return ''
}

function Test-LocalBuildNeeded {
  param(
    [string]$Root,
    [switch]$Force
  )

  if ($Force) {
    return '已请求强制重新构建'
  }

  $clientIndex = Join-Path $Root 'dist\client\index.html'
  $workerEntry = Join-Path $Root 'dist\lvtushouji_site_local\index.js'
  $workerCfg = Join-Path $Root 'dist\lvtushouji_site_local\wrangler.json'
  if (-not (Test-Path -LiteralPath $clientIndex) -or -not (Test-Path -LiteralPath $workerEntry) -or -not (Test-Path -LiteralPath $workerCfg)) {
    return '本地生产构建产物尚未生成'
  }

  $deployPointer = Join-Path $Root '.wrangler\deploy\config.json'
  if (-not (Test-Path -LiteralPath $deployPointer)) {
    return '缺少 .wrangler/deploy/config.json 构建指针'
  }
  $pointerText = Get-Content -LiteralPath $deployPointer -Raw -Encoding UTF8
  if ($pointerText -notmatch 'lvtushouji_site_local') {
    return '当前构建指针指向生产配置，正在切换回本地安全产物'
  }

  $statePath = Join-Path $Root '.local-console\local-review-build.json'
  $headSha = Get-GitHeadSha -Root $Root
  if ($headSha -and (Test-Path -LiteralPath $statePath)) {
    try {
      $state = Get-Content -LiteralPath $statePath -Raw -Encoding UTF8 | ConvertFrom-Json
      if ($state.headSha -and $state.headSha -ne $headSha) {
        return 'Git 提交已变更，需要同步重新构建'
      }
    } catch {
      return '构建缓存状态无效，需要重新构建'
    }
  }

  $builtTime = (Get-Item -LiteralPath $clientIndex).LastWriteTimeUtc
  $watchFiles = @(
    'index.html',
    'vite.config.ts',
    'wrangler.jsonc',
    'package.json',
    '.dev.vars'
  )
  foreach ($rel in $watchFiles) {
    $full = Join-Path $Root $rel
    if ((Test-Path -LiteralPath $full) -and ((Get-Item -LiteralPath $full).LastWriteTimeUtc -gt $builtTime)) {
      return "配置文件 $rel 已更新"
    }
  }

  foreach ($dirName in @('src', 'public', 'migrations')) {
    $dirPath = Join-Path $Root $dirName
    if (Test-Path -LiteralPath $dirPath) {
      $newer = Get-ChildItem -LiteralPath $dirPath -Recurse -File -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTimeUtc -gt $builtTime } |
        Select-Object -First 1
      if ($newer) {
        return "源码/资源文件 $($newer.Name) 已修改"
      }
    }
  }

  return $null
}

function Invoke-LocalBuild {
  param(
    [string]$Root,
    [string]$NodeExe
  )

  $viteCli = Join-Path $Root 'node_modules\vite\bin\vite.js'
  if (-not (Test-Path -LiteralPath $viteCli)) {
    throw "未找到 Vite CLI: $viteCli"
  }

  Write-Host '[构建] 正在执行本地生产构建 (vite build -> dist/lvtushouji_site_local)...' -ForegroundColor Cyan
  $sw = [Diagnostics.Stopwatch]::StartNew()
  Push-Location $Root
  try {
    $prevConfig = $env:CLOUDFLARE_CONFIG_PATH
    Remove-Item Env:CLOUDFLARE_CONFIG_PATH -ErrorAction SilentlyContinue
    try {
      & $NodeExe $viteCli build
      $code = $LASTEXITCODE
    } finally {
      if ($null -ne $prevConfig) {
        $env:CLOUDFLARE_CONFIG_PATH = $prevConfig
      }
    }
    if ($code -ne 0) {
      throw "本地构建失败（退出码 $code）。请先修复上述编译错误。"
    }
  } finally {
    Pop-Location
  }
  $sw.Stop()

  $consoleDir = Join-Path $Root '.local-console'
  New-Item -ItemType Directory -Path $consoleDir -Force | Out-Null
  $stateObj = [ordered]@{
    headSha = (Get-GitHeadSha -Root $Root)
    builtAt = (Get-Date).ToString('o')
    target  = 'lvtushouji_site_local'
  }
  $statePath = Join-Path $consoleDir 'local-review-build.json'
  [System.IO.File]::WriteAllText($statePath, ($stateObj | ConvertTo-Json), [System.Text.UTF8Encoding]::new($false))

  Write-Host ("[构建] 完成，耗时 {0:N1}s（本地构建指针已锁定至 dist/lvtushouji_site_local）。" -f $sw.Elapsed.TotalSeconds) -ForegroundColor Green
}

function Stop-ProcessTree {
  param([int]$ProcessId)
  if ($ProcessId -le 0) { return }
  try {
    $proc = Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    if (-not $proc) { return }
    $taskkill = Get-Command taskkill.exe -ErrorAction SilentlyContinue
    if ($taskkill) {
      & $taskkill.Source /PID $ProcessId /T /F 2>$null | Out-Null
    } else {
      Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
    }
  } catch {
    # ignore already-exited process
  }
}

function Resolve-ReviewPort {
  param(
    [string]$Root,
    [int]$DesiredPort
  )

  $normRoot = $Root.TrimEnd('\').ToLowerInvariant()
  for ($offset = 0; $offset -le 20; $offset += 1) {
    $candidate = $DesiredPort + $offset
    $listeners = @(Get-NetTCPConnection -LocalPort $candidate -State Listen -ErrorAction SilentlyContinue)
    if ($listeners.Count -eq 0) {
      return $candidate
    }

    $reclaimedAll = $true
    foreach ($listener in $listeners) {
      $ownerPid = [int]$listener.OwningProcess
      if ($ownerPid -le 0) {
        $reclaimedAll = $false
        continue
      }
      $cim = Get-CimInstance Win32_Process -Filter "ProcessId=$ownerPid" -ErrorAction SilentlyContinue
      $cmdLine = if ($cim -and $cim.CommandLine) { $cim.CommandLine.ToLowerInvariant() } else { '' }
      # Require the actual CLI path, not just the port or a similarly named project.
      $vitePath = Join-Path $normRoot 'node_modules\vite\bin\vite.js'
      $isProjectVite = $cmdLine.Replace('/', '\') -match ('(?:^|[\s"])' + [regex]::Escape($vitePath) + '(?:[\s"]|$)')
      if ($isProjectVite) {
        Write-Host "[端口] 检测到旧的本地预览实例占用 $candidate (PID $ownerPid)，正在重启替换为最新实例..." -ForegroundColor Yellow
        Stop-ProcessTree -ProcessId $ownerPid
        Start-Sleep -Milliseconds 400
      } else {
        $reclaimedAll = $false
      }
    }

    $remaining = @(Get-NetTCPConnection -LocalPort $candidate -State Listen -ErrorAction SilentlyContinue)
    if ($reclaimedAll -and $remaining.Count -eq 0) {
      return $candidate
    }
    if ($offset -eq 0) {
      Write-Host "[端口] 端口 $candidate 已被其他程序占用，自动尝试下一个可用端口..." -ForegroundColor Yellow
    }
  }

  throw "端口 $DesiredPort..$($DesiredPort + 20) 均被占用，请关闭占用进程或通过 -Port 指定空闲端口。"
}

function Invoke-FullPreDeployChecks {
  param([string]$Root)

  Write-Host ''
  Write-Host '=== 运行上线前全量门禁检查 ===' -ForegroundColor Cyan
  Push-Location $Root
  try {
    Write-Host '[1/3] TypeScript 类型检查 (npm run typecheck)...' -ForegroundColor Cyan
    & npm run typecheck
    if ($LASTEXITCODE -ne 0) { throw "typecheck 失败（退出码 $LASTEXITCODE）" }

    Write-Host '[2/3] 单元测试与 Workers 运行时测试 (npm run test:unit)...' -ForegroundColor Cyan
    & npm run test:unit
    if ($LASTEXITCODE -ne 0) { throw "test:unit 失败（退出码 $LASTEXITCODE）" }

    Write-Host '[3/3] 隔离边界与 E2E 静态校验 (node tests/e2e/verify-suite.mjs)...' -ForegroundColor Cyan
    & node tests/e2e/verify-suite.mjs
    if ($LASTEXITCODE -ne 0) { throw "verify-suite 失败（退出码 $LASTEXITCODE）" }

    Write-Host '[通过] 全部上线前全量检查已通过！' -ForegroundColor Green
  } finally {
    Pop-Location
  }
}

$script:ServerProc = $null
$script:ActivePort = 0
$script:UseDevMode = [bool]$Dev
$script:OutLog = Join-Path $ProjectRoot '.local-console\local-review.out.log'
$script:ErrLog = Join-Path $ProjectRoot '.local-console\local-review.err.log'
$script:AuditScript = Join-Path $ScriptDir 'local-review-audit.mjs'
$script:NodeExe = Resolve-NodePath

function Stop-ActiveServer {
  if ($script:ServerProc) {
    try {
      if (-not $script:ServerProc.HasExited) {
        Stop-ProcessTree -ProcessId $script:ServerProc.Id
      }
    } catch {
      # ignore
    } finally {
      $script:ServerProc = $null
    }
  }
}

function Start-ReviewServer {
  param(
    [switch]$ForceRebuild
  )

  Stop-ActiveServer
  Remove-Item Env:CLOUDFLARE_CONFIG_PATH -ErrorAction SilentlyContinue

  if (-not $script:UseDevMode) {
    $reason = Test-LocalBuildNeeded -Root $ProjectRoot -Force:$ForceRebuild
    if ($reason) {
      Write-Host "[构建] 触发构建原因：$reason" -ForegroundColor DarkCyan
      Invoke-LocalBuild -Root $ProjectRoot -NodeExe $script:NodeExe
    } else {
      Write-Host '[构建] 本地产物已是最新，跳过重复编译，秒级启动预览...' -ForegroundColor Green
    }
  }

  $targetPort = if ($Port -gt 0) {
    $Port
  } elseif ($script:UseDevMode) {
    5173
  } else {
    4173
  }

  $script:ActivePort = Resolve-ReviewPort -Root $ProjectRoot -DesiredPort $targetPort
  $consoleDir = Join-Path $ProjectRoot '.local-console'
  New-Item -ItemType Directory -Path $consoleDir -Force | Out-Null
  Set-Content -LiteralPath $script:OutLog -Value '' -Encoding UTF8
  Set-Content -LiteralPath $script:ErrLog -Value '' -Encoding UTF8

  $viteCli = Join-Path $ProjectRoot 'node_modules\vite\bin\vite.js'
  $viteArgs = if ($script:UseDevMode) {
    @("`"$viteCli`"", '--host', '127.0.0.1', '--port', "$($script:ActivePort)", '--strictPort')
  } else {
    @("`"$viteCli`"", 'preview', '--host', '127.0.0.1', '--port', "$($script:ActivePort)", '--strictPort')
  }

  $modeLabel = if ($script:UseDevMode) { '开发热更新模式 (vite dev)' } else { '本地生产预览模式 (vite preview)' }
  Write-Host "[启动] 正在启动 $modeLabel -> http://127.0.0.1:$($script:ActivePort) ..." -ForegroundColor Cyan

  $script:ServerProc = Start-Process `
    -FilePath $script:NodeExe `
    -ArgumentList $viteArgs `
    -WorkingDirectory $ProjectRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $script:OutLog `
    -RedirectStandardError $script:ErrLog `
    -PassThru

  $ready = $false
  $probeUrl = "http://127.0.0.1:$($script:ActivePort)/api/library"
  for ($i = 0; $i -lt 60; $i += 1) {
    if ($script:ServerProc.HasExited) {
      break
    }
    try {
      $resp = Invoke-WebRequest -Uri $probeUrl -UseBasicParsing -TimeoutSec 2 -ErrorAction Stop
      if ($resp.StatusCode -eq 200) {
        $ready = $true
        break
      }
    } catch {
      Start-Sleep -Milliseconds 350
    }
  }

  if (-not $ready) {
    Write-Host '[错误] 本地服务器未能在预期时间内就绪。最近日志输出：' -ForegroundColor Red
    if (Test-Path -LiteralPath $script:OutLog) {
      Get-Content -LiteralPath $script:OutLog -Tail 30 -ErrorAction SilentlyContinue | Write-Host
    }
    if (Test-Path -LiteralPath $script:ErrLog) {
      Get-Content -LiteralPath $script:ErrLog -Tail 30 -ErrorAction SilentlyContinue | Write-Host -ForegroundColor Red
    }
    Stop-ActiveServer
    throw '本地服务器启动失败。'
  }

  if (Test-Path -LiteralPath $script:AuditScript) {
    $auditMode = if ($script:UseDevMode) { 'dev' } else { 'preview' }
    & $script:NodeExe $script:AuditScript --origin "http://127.0.0.1:$($script:ActivePort)" --mode $auditMode
    if ($LASTEXITCODE -ne 0) {
      throw "本地上线前巡检未通过（退出码 $LASTEXITCODE）。"
    }
  }
}

function Show-ControlBanner {
  $origin = "http://127.0.0.1:$($script:ActivePort)"
  $modeBadge = if ($script:UseDevMode) { 'DEV 热更新' } else { 'PREVIEW 生产产物预演' }
  try {
    $Host.UI.RawUI.WindowTitle = "旅途手记 · 本地审核台 ($origin)"
  } catch {
    # ignore host without RawUI
  }

  Write-Host ''
  Write-Host '======================================================================' -ForegroundColor DarkCyan
  Write-Host "  旅途手记 · 上线前本地审核台 [$modeBadge]" -ForegroundColor White
  Write-Host "  访问地址: $origin/" -ForegroundColor Green
  Write-Host "  项目目录: $ProjectRoot" -ForegroundColor Gray
  Write-Host '  数据隔离: wrangler.jsonc (remote: false · 本地 D1 / R2 / DO 模拟)' -ForegroundColor Gray
  Write-Host '----------------------------------------------------------------------' -ForegroundColor DarkCyan
  Write-Host '  快捷操作：' -ForegroundColor Yellow
  Write-Host '    [B] 打开首页      [A] 打开整理台 (/admin)    [S] 沙暴行动 (/arcade/arena)'
  Write-Host '    [R] 重新构建重启  [D] 切换 预览/热更新 模式  [C] 运行上线前全量检查'
  Write-Host '    [L] 查看服务端日志                           [Q] 停止服务并退出'
  Write-Host '======================================================================' -ForegroundColor DarkCyan
  Write-Host ''
}

try {
  Clear-Host -ErrorAction SilentlyContinue
  Write-Host '=== 旅途手记 · 一键本地启动（部署上线前审核）===' -ForegroundColor Cyan
  Write-Host "工作目录: $ProjectRoot" -ForegroundColor DarkGray

  Ensure-LocalPrerequisites -Root $ProjectRoot -NodeExe $script:NodeExe

  if ($RunFullChecks) {
    Invoke-FullPreDeployChecks -Root $ProjectRoot
  }

  Start-ReviewServer -ForceRebuild:$ForceBuild

  if ($VerifyOnly) {
    Write-Host '[完成] VerifyOnly 校验完成，正在关闭临时本地服务器。' -ForegroundColor Green
    exit 0
  }

  $origin = "http://127.0.0.1:$($script:ActivePort)"
  if (-not $NoOpen) {
    Write-Host "[浏览器] 正在为您打开 $origin/ ..." -ForegroundColor Cyan
    Start-Process "$origin/" | Out-Null
  }

  Show-ControlBanner

  if ([Console]::IsInputRedirected -or -not [Environment]::UserInteractive) {
    Write-Host '[提示] 非交互式终端运行中，等待服务器进程退出 (Ctrl+C 可停止)...' -ForegroundColor DarkGray
    $script:ServerProc.WaitForExit()
    exit $script:ServerProc.ExitCode
  }

  while ($true) {
    if ($script:ServerProc.HasExited) {
      Write-Host "[警告] 本地服务器已意外退出 (退出码 $($script:ServerProc.ExitCode))。" -ForegroundColor Red
      if (Test-Path -LiteralPath $script:ErrLog) {
        Get-Content -LiteralPath $script:ErrLog -Tail 20 -ErrorAction SilentlyContinue | Write-Host -ForegroundColor Red
      }
      break
    }

    if ([Console]::KeyAvailable) {
      $key = [Console]::ReadKey($true)
      $ch = $key.KeyChar.ToString().ToUpperInvariant()
      $curOrigin = "http://127.0.0.1:$($script:ActivePort)"

      switch ($ch) {
        'B' {
          Write-Host "[操作] 打开首页 $curOrigin/" -ForegroundColor Cyan
          Start-Process "$curOrigin/" | Out-Null
        }
        'A' {
          Write-Host "[操作] 打开整理台 $curOrigin/admin" -ForegroundColor Cyan
          Start-Process "$curOrigin/admin" | Out-Null
        }
        'S' {
          Write-Host "[操作] 打开沙暴行动 $curOrigin/arcade/arena" -ForegroundColor Cyan
          Start-Process "$curOrigin/arcade/arena" | Out-Null
        }
        'R' {
          Write-Host '[操作] 正在重新构建并重启本地服务器...' -ForegroundColor Cyan
          Start-ReviewServer -ForceRebuild
          Start-Process "http://127.0.0.1:$($script:ActivePort)/" | Out-Null
          Show-ControlBanner
        }
        'D' {
          $script:UseDevMode = -not $script:UseDevMode
          Write-Host "[操作] 切换运行模式 -> $(if ($script:UseDevMode) { '开发热更新' } else { '生产预览' })..." -ForegroundColor Cyan
          Start-ReviewServer
          Start-Process "http://127.0.0.1:$($script:ActivePort)/" | Out-Null
          Show-ControlBanner
        }
        'C' {
          try {
            Invoke-FullPreDeployChecks -Root $ProjectRoot
          } catch {
            Write-Host "[失败] $_" -ForegroundColor Red
          }
          Show-ControlBanner
        }
        'L' {
          Write-Host '--- 最近服务端标准输出 ---' -ForegroundColor DarkCyan
          if (Test-Path -LiteralPath $script:OutLog) {
            Get-Content -LiteralPath $script:OutLog -Tail 25 -ErrorAction SilentlyContinue | Write-Host
          }
          Write-Host '--- 最近服务端错误输出 ---' -ForegroundColor DarkCyan
          if (Test-Path -LiteralPath $script:ErrLog) {
            Get-Content -LiteralPath $script:ErrLog -Tail 25 -ErrorAction SilentlyContinue | Write-Host -ForegroundColor Yellow
          }
        }
        'Q' {
          Write-Host '[退出] 正在关闭本地审核服务...' -ForegroundColor Yellow
          return
        }
      }
    }

    Start-Sleep -Milliseconds 150
  }
} catch {
  Write-Host ''
  Write-Host "[失败] $($_.Exception.Message)" -ForegroundColor Red
  if (-not $VerifyOnly -and -not [Console]::IsInputRedirected -and [Environment]::UserInteractive) {
    Write-Host '按任意键关闭此窗口...' -ForegroundColor DarkGray
    [void][Console]::ReadKey($true)
  }
  exit 1
} finally {
  Stop-ActiveServer
}
