# SpectralMosaic local preview server.
# HttpListener on http://127.0.0.1:4173/ . If Windows denies the URL ACL,
# fall back to a TcpListener on the same address so a non-admin company PC can still open the app.
$ErrorActionPreference = 'Stop'
$Port = 4173
$Prefix = "http://127.0.0.1:$Port/"
$Root = [System.IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))
if (-not $Root.EndsWith('\')) { $Root += '\' }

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
  Start-Process $Prefix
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
  Start-Process $Prefix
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
  if ($_.Exception.InnerException -is [System.Net.HttpListenerException] -or $_.Exception.Message -match 'Access is denied|拒绝访问') {
    Start-TcpFallbackServer
  } else {
    Write-Host "启动失败：$($_.Exception.Message)"
    exit 1
  }
}
