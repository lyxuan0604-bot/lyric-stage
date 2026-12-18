// 精准时间助手: reads YouTube Music's exact playing position from Windows' media controls
// (the same place Melos reads it: position to the millisecond, plus when it was taken) and
// offers it to the 歌词舞台 website at http://127.0.0.1:26539/now. Read-only, this computer only,
// and only answered to the 歌词舞台 website.
//
// Windows' media controls are read with the PowerShell that comes with Windows, which can use the
// Windows Runtime media API without any extra program.
const http = require('http');
const { spawn } = require('child_process');

const PORT = 26539;
const ALLOWED_ORIGINS = new Set([
  'https://lyric-stage-lyxuan0604-bot.vercel.app',
  'https://lyric-stage-zeta.vercel.app',
  'https://lyric-stage-git-main-lyxuan0604-bot.vercel.app',
]);

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
function Say($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush() }
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTask = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation` + '`' + String.raw`1' })[0]
  function Await($op, [Type]$type, $ms = 3000) { $t = $asTask.MakeGenericMethod($type).Invoke($null, @($op)); $null = $t.Wait($ms); if ($t.IsCompleted) { $t.Result } else { $null } }
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime]
  $null = [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime]
  $mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
  if ($null -eq $mgr) { throw 'media controls did not answer' }
} catch { Say @{ error = "init: $($_.Exception.Message)" }; exit 2 }
$title = ''; $artist = ''; $metaAt = [DateTime]::MinValue; $metaApp = ''
while ($true) {
  try {
    $s = $null
    foreach ($x in $mgr.GetSessions()) { if ($x.SourceAppUserModelId -match 'youtube') { $s = $x; break } }
    if ($null -eq $s) { $s = $mgr.GetCurrentSession() }
    if ($null -eq $s) { Say @{ none = $true } }
    else {
      $tl = $s.GetTimelineProperties()
      $pi = $s.GetPlaybackInfo()
      # The song's name is asked for at most every 2 seconds and never holds the position up
      # for more than a moment (the position readings keep coming every 200 ms).
      if ($s.SourceAppUserModelId -ne $metaApp -or ([DateTime]::UtcNow - $metaAt).TotalMilliseconds -gt 2000) {
        $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties]) 400
        if ($null -ne $p) { $title = $p.Title; $artist = $p.Artist }
        $metaAt = [DateTime]::UtcNow; $metaApp = $s.SourceAppUserModelId
      }
      Say ([ordered]@{
        app = $s.SourceAppUserModelId; status = $pi.PlaybackStatus.ToString()
        pos = $tl.Position.TotalSeconds; start = $tl.StartTime.TotalSeconds; end = $tl.EndTime.TotalSeconds
        updated = $tl.LastUpdatedTime.ToUnixTimeMilliseconds(); now = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        title = $title; artist = $artist
      })
    }
  } catch { Say @{ error = $_.Exception.Message } }
  Start-Sleep -Milliseconds 200
}
`;

let latest = { error: 'starting' };
let latestAt = 0;
let child = null;
let stopped = false;
let restarts = 0;

function startReader() {
  if (process.platform !== 'win32' || stopped) { latest = { error: 'not windows' }; return; }
  const encoded = Buffer.from(SCRIPT, 'utf16le').toString('base64');
  child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { windowsHide: true });
  let buf = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('{')) continue;
      try { latest = JSON.parse(line); latestAt = Date.now(); restarts = 0; } catch { /* ignore */ }
    }
  });
  child.on('exit', () => {
    child = null;
    if (stopped) return;
    restarts += 1;
    setTimeout(startReader, Math.min(30000, 1000 * 2 ** Math.min(restarts, 5)));
  });
}

function startServer() {
  const server = http.createServer((req, res) => {
    const origin = req.headers.origin || '';
    if (ALLOWED_ORIGINS.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Access-Control-Allow-Methods', 'GET');
    }
    if (req.method === 'OPTIONS') { res.writeHead(ALLOWED_ORIGINS.has(origin) ? 204 : 403); res.end(); return; }
    if (req.method !== 'GET' || !req.url.startsWith('/now')) { res.writeHead(404); res.end(); return; }
    if (origin && !ALLOWED_ORIGINS.has(origin)) { res.writeHead(403); res.end(); return; }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ...latest, age: latestAt ? Date.now() - latestAt : null, helper: 1 }));
  });
  server.on('error', () => { /* port taken: another copy is serving */ });
  server.listen(PORT, '127.0.0.1');
  return server;
}

module.exports = {
  start() { startReader(); return startServer(); },
  stop() { stopped = true; try { child && child.kill(); } catch { /* ignore */ } },
};
