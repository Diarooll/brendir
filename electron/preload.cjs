const { contextBridge, ipcRenderer } = require('electron')

// A tela só enxerga estas funções; quem mexe nos arquivos é o processo principal.
contextBridge.exposeInMainWorld('desktop', {
  save: (bytes) => ipcRenderer.invoke('save', bytes),
  exportStl: (bytes) => ipcRenderer.invoke('export-stl', bytes),
  open: () => ipcRenderer.invoke('open'),
  accept: () => ipcRenderer.invoke('accept'),
  forget: () => ipcRenderer.invoke('forget'),
  confirm: () => ipcRenderer.invoke('confirm'),
  close: () => ipcRenderer.send('close'),
  setUnsaved: (value) => ipcRenderer.send('unsaved', value),
  onSaveAndClose: (fn) => ipcRenderer.on('save-and-close', () => fn()),
})
