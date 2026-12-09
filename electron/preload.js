const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('cc2Desktop', {
  getServer: () => ipcRenderer.invoke('server:get'),
  setServer: (url) => ipcRenderer.invoke('server:set', url),
  resetServer: () => ipcRenderer.invoke('server:reset'),
});
