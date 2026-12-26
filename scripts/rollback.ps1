# 将 DSH 桌面 profile 回滚到安装 dsh-auto-approve 之前，并移除已复制进 profile 的插件文件。
# 用法：powershell -ExecutionPolicy Bypass -File D:\Deepseek\dsh-auto-approve\scripts\rollback.ps1
$ErrorActionPreference = 'Stop'

$packageDir = Split-Path $PSScriptRoot -Parent
$backupDir = Join-Path $packageDir '_profile-backup'
$profileDir = if ($env:DSH_PROFILE_DIR) { $env:DSH_PROFILE_DIR } else { Join-Path $env:USERPROFILE '.dsh\profiles\desktop' }

$files = @('package.json', 'pnpm-lock.yaml', 'cordis.patch.yml', 'pnpm-workspace.yaml')
foreach ($name in $files) {
    if (-not (Test-Path -LiteralPath (Join-Path $backupDir $name))) {
        throw "备份不完整，缺少 $backupDir\$name；已中止，未改动 profile。"
    }
}
if (-not (Test-Path -LiteralPath $profileDir)) { throw "找不到 profile 目录：$profileDir" }

# 先校验可写，避免只恢复了一半。
$probe = Join-Path $profileDir ('.rollback-probe-' + [guid]::NewGuid().ToString('N'))
try {
    [System.IO.File]::WriteAllText($probe, '')
    Remove-Item -LiteralPath $probe -Force
} catch {
    throw "当前 shell 无法写入 $profileDir（DSH 沙箱会拦截）。请在 DSH 之外以当前用户运行本脚本，或让 DSH 以 danger-full-access 执行。原始错误：$($_.Exception.Message)"
}

foreach ($name in $files) {
    Copy-Item -LiteralPath (Join-Path $backupDir $name) -Destination (Join-Path $profileDir $name) -Force
    Write-Host "已恢复 $name"
}

$installed = Join-Path $profileDir 'node_modules\dsh-auto-approve'
if (Test-Path -LiteralPath $installed) {
    Remove-Item -LiteralPath $installed -Recurse -Force
    Write-Host '已移除 node_modules\dsh-auto-approve'
}

Write-Host ''
Write-Host '回滚完成。请重启 DeepSeek Harness（或在运行中等待 profile 热重载）。'
Write-Host '说明：profile 的 node_modules 里可能还留有本插件的传递依赖，但 package.json / lockfile 已不再引用它们，DSH 不会加载。'
