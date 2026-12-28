const { contextBridge, ipcRenderer } = require('electron');

const on = channel => listener => ipcRenderer.on(channel, (_, value) => listener(value));
contextBridge.exposeInMainWorld('desktop', {
  info: () => ipcRenderer.invoke('info'),
  ready: () => ipcRenderer.send('ready'),
  setDirty: value => ipcRenderer.send('dirty', value),
  confirmDiscard: () => ipcRenderer.invoke('discard'),
  setTitlebar: (color, symbol) => ipcRenderer.send('titlebar', color, symbol),
  save: (bytes, name, extension) => ipcRenderer.invoke('save', bytes, name, extension),
  reveal: file => ipcRenderer.invoke('reveal', file),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onMenu: on('menu'),
  onUpdate: on('update'),
  onUpdateProgress: on('update-progress'),
});
