const { app, BrowserWindow, Menu } = require('electron')
const path = require('node:path')

app.whenReady().then(() => {
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#26272b',
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.once('ready-to-show', () => {
    win.maximize()
    win.show()
  })
  win.loadFile(path.join(__dirname, '../dist/index.html'))
})

app.on('window-all-closed', () => app.quit())
