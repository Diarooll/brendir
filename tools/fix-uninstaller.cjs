// O electron-builder, no Mac, gera o desinstalador do Windows com o checksum (CRC) errado.
// O Windows se recusa a abrir, e a atualização falha junto, porque ela desinstala a versão antiga antes.
// Isto roda no lugar da assinatura digital, logo antes de o desinstalador entrar no pacote.
const { readFile, writeFile } = require('node:fs/promises')
const { crc32 } = require('node:zlib')

const SIGNATURE = Buffer.from('efbeadde4e756c6c736f6674496e7374', 'hex')

/** Onde fica o CRC e quanto ele deveria valer. O NSIS confere do byte 512 até antes dele. */
function checksum(file) {
  let head = 0
  while (head < file.length && !file.subarray(head + 4, head + 20).equals(SIGNATURE)) head += 512
  if (head >= file.length) throw new Error('Isto não é um arquivo do NSIS')
  const at = head + file.readUInt32LE(head + 24) - 4
  if (at + 4 !== file.length) throw new Error('Tamanho inesperado do arquivo do NSIS')
  return { at, stored: file.readUInt32LE(at), right: crc32(file.subarray(512, at)) >>> 0 }
}

module.exports = async ({ path }) => {
  if (!path.endsWith('__uninstaller.exe')) return
  const file = await readFile(path)
  const { at, right } = checksum(file)
  file.writeUInt32LE(right, at)
  await writeFile(path, file)
}
module.exports.checksum = checksum
