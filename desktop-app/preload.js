// The only things the lyric page may ask of this program.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('lyricDesk', {
  setClickThrough: (v) => ipcRenderer.send('click-through', !!v),
  quit: () => ipcRenderer.send('quit'),
  lock: () => ipcRenderer.send('lock', true),
  onLocked: (cb) => ipcRenderer.on('locked', (_e, v) => cb(!!v)),
  localFetch: (req) => ipcRenderer.invoke('local-fetch', req),
});
