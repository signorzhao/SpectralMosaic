@echo off
rem Company PCs often use RemoteSigned. A downloaded .ps1 keeps Mark of the Web
rem and is refused even with -ExecutionPolicy Bypass -File. This launcher never
rem -File's a script: it copies itself and runs the payload below as -Command.
chcp 65001 >nul
cd /d "%~dp0"
title SpectralMosaic
echo 正在启动 SpectralMosaic：http://127.0.0.1:4173/
echo 请不要直接双击 index.html。浏览器需要通过 http://127.0.0.1:4173/ 打开。
set "SMCOPY=%TEMP%\spectral-mosaic-preview-launcher.txt"
copy /y "%~f0" "%SMCOPY%" >nul
if errorlevel 1 (
  echo 无法准备启动脚本。
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$env:SM_ROOT='%~dp0'; $raw=[IO.File]::ReadAllBytes('%SMCOPY%'); $text=[Text.Encoding]::UTF8.GetString($raw); $mark='#'+'__PS__'; $at=$text.LastIndexOf($mark); if ($at -lt 0) { Write-Host 'SpectralMosaic launcher payload missing.'; exit 1 }; & ([scriptblock]::Create($text.Substring($at + $mark.Length)))"
set "SMERR=%ERRORLEVEL%"
del /f /q "%SMCOPY%" >nul 2>&1
echo.
echo 服务已停止。
pause
exit /b %SMERR%
#__PS__
# HttpListener on http://127.0.0.1:4173/ . If Windows denies the URL ACL,
# fall back to TcpListener on the same address so a non-admin PC can still open the app.
$ErrorActionPreference = 'Stop'
$Port = 4173
$Prefix = "http://127.0.0.1:$Port/"
$Root = $env:SM_ROOT
if ([string]::IsNullOrWhiteSpace($Root)) {
  Write-Host "启动失败：找不到解压目录。"
  exit 1
}
$Root = [System.IO.Path]::GetFullPath($Root)
$sep = [System.IO.Path]::DirectorySeparatorChar
if (-not $Root.EndsWith([string]$sep)) { $Root += $sep }
if (-not (Test-Path -LiteralPath (Join-Path $Root 'index.html'))) {
  Write-Host "找不到 index.html。请把压缩包里的全部文件解压到同一个文件夹后再双击 start.bat。"
  exit 1
}

$Mime = @{
  '.html'  = 'text/html; charset=utf-8'
  '.js'    = 'text/javascript; charset=utf-8'
  '.mjs'   = 'text/javascript; charset=utf-8'
  '.css'   = 'text/css; charset=utf-8'
  '.json'  = 'application/json; charset=utf-8'
  '.svg'   = 'image/svg+xml'
  '.png'   = 'image/png'
  '.jpg'   = 'image/jpeg'
  '.jpeg'  = 'image/jpeg'
  '.gif'   = 'image/gif'
  '.webp'  = 'image/webp'
  '.ico'   = 'image/x-icon'
  '.wasm'  = 'application/wasm'
  '.woff'  = 'font/woff'
  '.woff2' = 'font/woff2'
  '.ttf'   = 'font/ttf'
  '.map'   = 'application/json; charset=utf-8'
  '.txt'   = 'text/plain; charset=utf-8'
  '.wav'   = 'audio/wav'
  '.mp3'   = 'audio/mpeg'
}

function Get-SafeFile([string]$urlPath) {
  if ([string]::IsNullOrWhiteSpace($urlPath) -or $urlPath -eq '/') {
    $urlPath = '/index.html'
  }
  $rel = [Uri]::UnescapeDataString($urlPath).TrimStart('/')
  $rel = $rel.Replace('/', [System.IO.Path]::DirectorySeparatorChar)
  $full = [System.IO.Path]::GetFullPath((Join-Path $Root $rel))
  $rootFull = [System.IO.Path]::GetFullPath($Root)
  if (-not $full.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) {
    return $null
  }
  if (Test-Path -LiteralPath $full -PathType Leaf) {
    return $full
  }
  if ([System.IO.Path]::GetExtension($rel)) {
    return $null
  }
  $index = Join-Path $Root 'index.html'
  if (Test-Path -LiteralPath $index -PathType Leaf) {
    return $index
  }
  return $null
}

function Get-ContentType([string]$path) {
  $ext = [System.IO.Path]::GetExtension($path).ToLowerInvariant()
  if ($Mime.ContainsKey($ext)) { return $Mime[$ext] }
  return 'application/octet-stream'
}

function Start-HttpListenerServer {
  $listener = New-Object System.Net.HttpListener
  $listener.Prefixes.Add($Prefix)
  $listener.Start()
  Write-Host "SpectralMosaic  http://127.0.0.1:$Port/"
  Write-Host "关闭此窗口即停止。不要用 file:// 打开 index.html。"
  try { Start-Process $Prefix } catch { Write-Host "请在浏览器打开 $Prefix" }
  try {
    while ($listener.IsListening) {
      $context = $listener.GetContext()
      try {
        $file = Get-SafeFile $context.Request.Url.AbsolutePath
        if (-not $file) {
          $context.Response.StatusCode = 404
          $context.Response.Close()
          continue
        }
        $bytes = [System.IO.File]::ReadAllBytes($file)
        $context.Response.StatusCode = 200
        $context.Response.ContentType = Get-ContentType $file
        $context.Response.ContentLength64 = $bytes.Length
        $context.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        $context.Response.OutputStream.Flush()
        $context.Response.Close()
      } catch {
        try { $context.Response.Abort() } catch {}
      }
    }
  } finally {
    if ($listener.IsListening) { $listener.Stop() }
    $listener.Close()
  }
}

function Start-TcpFallbackServer {
  Write-Host "HttpListener 被系统拒绝，改用同一地址的备用监听（仍是 http://127.0.0.1:$Port/）。"
  $tcp = New-Object System.Net.Sockets.TcpListener ([System.Net.IPAddress]::Parse('127.0.0.1'), $Port)
  $tcp.Start()
  Write-Host "SpectralMosaic  http://127.0.0.1:$Port/"
  Write-Host "关闭此窗口即停止。不要用 file:// 打开 index.html。"
  try { Start-Process $Prefix } catch { Write-Host "请在浏览器打开 $Prefix" }
  try {
    while ($true) {
      $client = $tcp.AcceptTcpClient()
      try {
        $stream = $client.GetStream()
        $stream.ReadTimeout = 5000
        $buffer = New-Object byte[] 8192
        $read = $stream.Read($buffer, 0, $buffer.Length)
        if ($read -le 0) { continue }
        $text = [System.Text.Encoding]::ASCII.GetString($buffer, 0, $read)
        $first = ($text -split "`r`n")[0]
        $parts = $first -split ' '
        $urlPath = '/'
        if ($parts.Length -ge 2) { $urlPath = $parts[1] }
        $q = $urlPath.IndexOf('?')
        if ($q -ge 0) { $urlPath = $urlPath.Substring(0, $q) }
        $file = Get-SafeFile $urlPath
        if (-not $file) {
          $body = [System.Text.Encoding]::UTF8.GetBytes('404')
          $header = "HTTP/1.1 404 Not Found`r`nContent-Length: $($body.Length)`r`nConnection: close`r`n`r`n"
        } else {
          $body = [System.IO.File]::ReadAllBytes($file)
          $type = Get-ContentType $file
          $header = "HTTP/1.1 200 OK`r`nContent-Type: $type`r`nContent-Length: $($body.Length)`r`nConnection: close`r`n`r`n"
        }
        $headBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
        $stream.Write($headBytes, 0, $headBytes.Length)
        if ($body.Length -gt 0) { $stream.Write($body, 0, $body.Length) }
        $stream.Flush()
      } catch {
      } finally {
        $client.Close()
      }
    }
  } finally {
    $tcp.Stop()
  }
}

try {
  Start-HttpListenerServer
} catch [System.Net.HttpListenerException] {
  Start-TcpFallbackServer
} catch {
  $msg = $_.Exception.Message
  if ($_.Exception.InnerException) { $msg = $msg + ' ' + $_.Exception.InnerException.Message }
  if ($_.Exception.InnerException -is [System.Net.HttpListenerException] -or $msg -match 'Access is denied|拒绝访问') {
    Start-TcpFallbackServer
  } else {
    Write-Host "启动失败：$msg"
    if ($msg -match '只允许使用一次|already in use|正在使用|address already') {
      Write-Host "端口 4173 已被占用。请先关掉已经打开的预览窗口，再双击一次 start.bat。"
    }
    exit 1
  }
}
