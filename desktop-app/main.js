// 歌词舞台 · 桌面歌词
// A transparent window (not kept on top: other windows may cover it) showing the lyric bar from the 歌词舞台 website
// (/desk). The page itself connects to the YouTube Music desktop app and finds the lyrics; this
// program only provides the window, the tray icon and the lyricstage:// link that the website's
// "桌面歌词" button opens. While it runs it is also the 精准时间助手 (timeHelper.js): it hands the
// website YouTube Music's exact playing position from Windows' media controls.
const { app, BrowserWindow, Tray, Menu, screen, ipcMain, nativeImage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const timeHelper = require('./timeHelper');

const ORIGIN = 'https://lyric-stage-lyxuan0604-bot.vercel.app';
const PAGE = `${ORIGIN}/desk`;

// The website only lets its owner in (Vercel protection). This program carries its own key for
// it, put in bypass.json when the program is built (never in the public source code).
let BYPASS = '';
try { BYPASS = String(require('./bypass.json').secret || ''); } catch { /* no key: public site */ }

// The page talks to YouTube Music on this computer (127.0.0.1); allow that from the website.
app.commandLine.appendSwitch('disable-features', 'BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessSendPreflights,PrivateNetworkAccessRespectPreflightResults,LocalNetworkAccessChecks');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }
// So the website's "桌面歌词" button (lyricstage://open) can start this program.
app.setAsDefaultProtocolClient('lyricstage');

let win = null;
let tray = null;
let locked = false;
const settingsFile = () => path.join(app.getPath('userData'), 'window.json');
const readSettings = () => { try { return JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { return {}; } };
const saveSettings = (s) => { try { fs.writeFileSync(settingsFile(), JSON.stringify({ ...readSettings(), ...s })); } catch { /* ignore */ } };

const onScreen = (b) => b && screen.getAllDisplays().some((d) => {
  const a = d.workArea;
  return b.x < a.x + a.width - 50 && b.x + b.width > a.x + 50 && b.y < a.y + a.height - 30 && b.y + b.height > a.y + 30;
});

function setLocked(v) {
  locked = !!v;
  saveSettings({ locked });
  if (win) {
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.send('locked', locked);
  }
  buildTrayMenu();
}

function buildTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '把歌词条拿到最前面', click: () => { if (win) { win.showInactive(); win.moveTop(); } } },
    { label: win && win.isVisible() ? '隐藏歌词条' : '显示歌词条', click: () => { if (!win) return; if (win.isVisible()) win.hide(); else win.showInactive(); buildTrayMenu(); } },
    { label: '锁定歌词条（鼠标可以穿过去）', type: 'checkbox', checked: locked, click: (item) => setLocked(item.checked) },
    { label: '歌词条放回屏幕下方中间', click: () => { placeDefault(); } },
    { type: 'separator' },
    { label: '退出桌面歌词', click: () => app.quit() },
  ]));
}

function placeDefault() {
  if (!win) return;
  const a = screen.getPrimaryDisplay().workArea;
  const w = Math.min(1100, a.width - 80);
  const h = 170;
  win.setBounds({ x: Math.round(a.x + (a.width - w) / 2), y: a.y + a.height - h - 30, width: w, height: h });
}

function createWindow() {
  if (BYPASS) {
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${ORIGIN}/*`] }, (details, cb) => {
      cb({ requestHeaders: { ...details.requestHeaders, 'x-vercel-protection-bypass': BYPASS } });
    });
  }
  const s = readSettings();
  locked = !!s.locked;
  win = new BrowserWindow({
    width: 1100, height: 170, transparent: true, frame: false, resizable: true, minWidth: 400, minHeight: 90,
    alwaysOnTop: false, skipTaskbar: true, hasShadow: false, backgroundColor: '#00000000', show: false,
    title: '桌面歌词',
    // webSecurity off: the page (only ever the 歌词舞台 site, see will-navigate below) must reach
    // YouTube Music and the time helper on this computer (127.0.0.1), which the browser's
    // cross-site and local-network rules otherwise block inside this window.
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, webSecurity: false, allowRunningInsecureContent: true },
  });
  if (onScreen(s.bounds)) win.setBounds(s.bounds); else placeDefault();
  win.setIgnoreMouseEvents(true, { forward: true });
  const save = () => { if (win) saveSettings({ bounds: win.getBounds() }); };
  win.on('moved', save);
  win.on('resized', save);
  win.once('ready-to-show', () => { win.showInactive(); buildTrayMenu(); });

  // Only the 歌词舞台 page may load here; links elsewhere are not opened.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN)) e.preventDefault(); });
  win.webContents.on('did-fail-load', (_e, code, _d, url, isMain) => {
    if (!isMain || code === -3 || !String(url).startsWith(ORIGIN)) return;
    win.loadFile(path.join(__dirname, 'offline.html'));
    setTimeout(() => { if (win) win.loadURL(PAGE); }, 10000);
  });
  win.webContents.on('did-finish-load', () => win && win.webContents.send('locked', locked));
  win.loadURL(PAGE);
}

ipcMain.on('click-through', (e, v) => {
  if (!win || e.sender !== win.webContents) return;
  win.setIgnoreMouseEvents(locked ? true : !!v, { forward: true });
});
ipcMain.on('lock', (e) => { if (win && e.sender === win.webContents) setLocked(true); });
ipcMain.on('quit', (e) => { if (win && e.sender === win.webContents) app.quit(); });

app.on('second-instance', () => { if (win) { win.showInactive(); win.moveTop(); buildTrayMenu(); } });

app.whenReady().then(() => {
  timeHelper.start();
  createWindow();
  const icon = nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('桌面歌词（右键：锁定 / 退出）');
  // Covered by other windows: clicking the tray icon brings the lyric bar to the front.
  tray.on('click', () => { if (win) { win.showInactive(); win.moveTop(); buildTrayMenu(); } });
  buildTrayMenu();
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => timeHelper.stop());
