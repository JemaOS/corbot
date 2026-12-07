const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  preflight: () => ipcRenderer.invoke('preflight'),
  startInstall: () => ipcRenderer.invoke('install:start'),
  applyKeys: (keys) => ipcRenderer.invoke('keys:apply', keys),
  openApp: () => ipcRenderer.invoke('open:app'),
  openUrl: (url) => ipcRenderer.invoke('open:url', url),
  onLog: (fn) => ipcRenderer.on('install:log', (_event, line) => fn(line)),
  onSteps: (fn) => ipcRenderer.on('install:steps', (_event, state) => fn(state)),
  onDone: (fn) => ipcRenderer.on('install:done', (_event, result) => fn(result)),
});
