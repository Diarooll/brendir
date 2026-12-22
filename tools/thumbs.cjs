const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
const path = require('node:path')

const out = process.env.OUT ?? path.join(__dirname, '../src/thumbs')
app.whenReady().then(async () => {
  const { createServer } = await import('vite')
  const server = await createServer({ root: path.join(__dirname, '..'), server: { port: 5199 }, logLevel: 'error' })
  await server.listen()
  const win = new BrowserWindow({ show: false, width: 400, height: 400, webPreferences: { backgroundThrottling: false } })
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.log(e.message) })
  await win.loadURL('http://localhost:5199/tools/thumbs.html')
  const run = (code) => win.webContents.executeJavaScript(code)
  while (!(await run('!!window.photo'))) await new Promise((r) => setTimeout(r, 100))
  fs.mkdirSync(out, { recursive: true })
  const args = process.env.PHOTO ?? 'true, 0.5'
  for (const id of await run('window.ids')) {
    const url = await run(`photo('${id}', ${args})`)
    fs.writeFileSync(path.join(out, `${id}.webp`), Buffer.from(url.split(',')[1], 'base64'))
  }
  await server.close()
  app.exit(0)
})
