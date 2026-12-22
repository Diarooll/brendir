const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron')
const fs = require('node:fs/promises')
const path = require('node:path')

const FILTERS = [{ name: 'Projeto de escultura', extensions: ['escultura'] }]
let win = null
let currentFile = null // onde o projeto aberto está salvo
let candidate = null // arquivo escolhido, ainda não validado pela tela
let unsaved = false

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

/** Grava ao lado e troca no fim: se faltar luz no meio, o arquivo antigo continua inteiro. */
async function writeSafely(file, bytes) {
  const temporary = `${file}.tmp`
  await fs.writeFile(temporary, bytes)
  await fs.rename(temporary, file)
}

ipcMain.handle('save', async (_, bytes) => {
  let file = currentFile
  if (!file) {
    const result = await dialog.showSaveDialog(win, { defaultPath: 'meu-modelo.escultura', filters: FILTERS })
    if (result.canceled || !result.filePath) return null
    file = result.filePath
  }
  await writeSafely(file, bytes)
  currentFile = file
  return path.basename(file)
})
ipcMain.handle('export-stl', async (_, bytes) => {
  const name = currentFile ? path.basename(currentFile, '.escultura') : 'meu-modelo'
  const folder = currentFile ? path.dirname(currentFile) : app.getPath('documents')
  const result = await dialog.showSaveDialog(win, {
    defaultPath: path.join(folder, `${name}.stl`),
    filters: [{ name: 'Modelo pra impressão 3D', extensions: ['stl'] }],
  })
  if (result.canceled || !result.filePath) return null
  await writeSafely(result.filePath, bytes)
  return path.basename(result.filePath)
})
ipcMain.handle('open', async () => {
  const result = await dialog.showOpenDialog(win, { filters: FILTERS, properties: ['openFile'] })
  if (result.canceled) return null
  candidate = result.filePaths[0]
  return { name: path.basename(candidate), bytes: new Uint8Array(await fs.readFile(candidate)) }
})
ipcMain.handle('accept', () => { currentFile = candidate })
ipcMain.handle('forget', () => { currentFile = null })
ipcMain.handle('confirm', confirmDiscard)
ipcMain.on('unsaved', (_, value) => { unsaved = value })
ipcMain.on('close', () => win.destroy())

app.whenReady().then(() => {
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
})

app.on('window-all-closed', () => app.quit())
