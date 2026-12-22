const { contextBridge, ipcRenderer } = require('electron')

// A tela só enxerga estas funções; quem mexe nos arquivos é o processo principal.
contextBridge.exposeInMainWorld('desktop', {
  list: () => ipcRenderer.invoke('list'),
  save: (bytes, thumb) => ipcRenderer.invoke('save', bytes, thumb),
  read: (name) => ipcRenderer.invoke('read', name),
  opened: (name) => ipcRenderer.invoke('opened', name),
  forget: () => ipcRenderer.invoke('forget'),
  rename: (name, wanted) => ipcRenderer.invoke('rename', name, wanted),
  remove: (name) => ipcRenderer.invoke('remove', name),
  bring: () => ipcRenderer.invoke('bring'),
  folder: () => ipcRenderer.invoke('folder'),
  exportStl: (bytes) => ipcRenderer.invoke('export-stl', bytes),
  installUpdate: () => ipcRenderer.send('install-update'),
  onUpdate: (fn) => ipcRenderer.on('update-ready', (_, version) => fn(version)),
  confirm: () => ipcRenderer.invoke('confirm'),
  close: () => ipcRenderer.send('close'),
  setUnsaved: (value) => ipcRenderer.send('unsaved', value),
  onSaveAndClose: (fn) => ipcRenderer.on('save-and-close', () => fn()),
})
