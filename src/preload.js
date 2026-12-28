const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = channel => listener => ipcRenderer.on(channel, (_, value) => listener(value));
contextBridge.exposeInMainWorld('desktop', {
  info: () => ipcRenderer.invoke('info'),
  ready: () => ipcRenderer.send('ready'),
  setDirty: value => ipcRenderer.send('dirty', value),
  confirmDiscard: () => ipcRenderer.invoke('discard'),
  setTitlebar: (color, symbol) => ipcRenderer.send('titlebar', color, symbol),
  save: (bytes, name, extension) => ipcRenderer.invoke('save', bytes, name, extension),
  saveProject: (bytes, name, fresh) => ipcRenderer.invoke('save-project', bytes, name, fresh),
  opened: file => ipcRenderer.send('opened', file ? webUtils.getPathForFile(file) : ''),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  saveInFolder: (bytes, name) => ipcRenderer.invoke('save-in-folder', bytes, name),
  keep: (photo, edits) => ipcRenderer.invoke('keep', photo, edits),
  kept: () => ipcRenderer.invoke('kept'),
  forget: () => ipcRenderer.invoke('forget'),
  reveal: file => ipcRenderer.invoke('reveal', file),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  onMenu: on('menu'),
  onOpen: on('open'),
  onUpdate: on('update'),
  onUpdateProgress: on('update-progress'),
});
