const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron')
const path = require('node:path')
const { Library, writeSafely } = require('./library.cjs')

const FILTERS = [{ name: 'Projeto do Brendir', extensions: ['escultura'] }]
let win = null
let library = null
let current = null // nome do projeto aberto, ou null se ainda não foi salvo
let unsaved = false
let update = null // versão nova já baixada

async function confirmDiscard() {
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    message: 'Salvar o que você fez?',
    detail: 'Se não salvar, as últimas mudanças serão perdidas.',
    buttons: ['Salvar', 'Não salvar', 'Cancelar'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
  })
  return ['save', 'discard', 'cancel'][response]
}

ipcMain.handle('list', async () => ({ version: app.getVersion(), update, current, projects: await library.list() }))
ipcMain.handle('save', async (_, bytes, thumb) => {
  const name = current ?? (await library.nextName())
  await library.write(name, bytes, thumb)
  current = name
  return name
})
ipcMain.handle('read', (_, name) => library.read(name))
ipcMain.handle('opened', (_, name) => {
  library.file(name) // confere se o nome é válido
  current = name
})
ipcMain.handle('forget', () => { current = null })
ipcMain.handle('rename', async (_, name, wanted) => {
  const next = await library.rename(name, wanted)
  if (current === name) current = next
  return next
})
ipcMain.handle('remove', async (_, name) => {
  const { response } = await dialog.showMessageBox(win, {
    type: 'question',
    message: `Apagar "${name}"?`,
    detail: 'O projeto vai pra lixeira do computador.',
    buttons: ['Apagar', 'Cancelar'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  })
  if (response !== 0) return false
  await shell.trashItem(library.file(name))
  await library.forgetThumb(name)
  if (current === name) current = null
  return true
})
ipcMain.handle('bring', async () => {
  const result = await dialog.showOpenDialog(win, { filters: FILTERS, properties: ['openFile'] })
  return result.canceled ? null : library.bring(result.filePaths[0])
})
ipcMain.handle('folder', async () => {
  await library.prepare()
  await shell.openPath(library.folder)
})
ipcMain.handle('export-stl', async (_, bytes) => {
  const result = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), `${current ?? 'meu-modelo'}.stl`),
    filters: [{ name: 'Modelo pra impressão 3D', extensions: ['stl'] }],
  })
  if (result.canceled || !result.filePath) return null
  await writeSafely(result.filePath, bytes)
  return path.basename(result.filePath)
})
ipcMain.handle('confirm', confirmDiscard)
ipcMain.on('unsaved', (_, value) => { unsaved = value })
ipcMain.on('close', () => win.destroy())

// ---------- atualização ----------
/** Baixa a versão nova em segundo plano. Sem internet, o app só continua como está. */
function watchUpdates() {
  if (!app.isPackaged) return
  const { autoUpdater } = require('electron-updater')
  autoUpdater.autoDownload = true
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.on('error', (error) => console.error('atualização:', error.message))
  autoUpdater.on('update-downloaded', ({ version }) => {
    update = version
    win?.webContents.send('update-ready', version)
  })
  const check = () => { if (!update) autoUpdater.checkForUpdates().catch(() => {}) }
  check()
  setInterval(check, 60 * 60 * 1000) // quem deixa o app aberto também fica sabendo
  ipcMain.on('install-update', () => {
    if (!update) return
    unsaved = false // a tela já perguntou e salvou
    autoUpdater.quitAndInstall(true, true)
  })
}

app.whenReady().then(() => {
  library = new Library(path.join(app.getPath('documents'), 'Brendir'), path.join(app.getPath('userData'), 'miniaturas'))
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null)
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    backgroundColor: '#26272b',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.once('ready-to-show', () => {
    win.maximize()
    win.show()
  })
  win.on('close', async (event) => {
    if (!unsaved) return
    event.preventDefault()
    const answer = await confirmDiscard()
    if (answer === 'discard') win.destroy()
    if (answer === 'save') win.webContents.send('save-and-close')
  })
  win.loadFile(path.join(__dirname, '../dist/index.html'))
  watchUpdates()
})

app.on('window-all-closed', () => app.quit())
