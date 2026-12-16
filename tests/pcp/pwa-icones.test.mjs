// tests/pcp/pwa-icones.test.mjs — ícones PNG do PWA derivados da logo
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const RAIZ = path.resolve(process.cwd())
const DIRETORIO = path.join(RAIZ, 'public', 'icons')

function dimensoes(caminho) {
  const buf = fs.readFileSync(caminho)
  assert.equal(
    buf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    true,
    `${caminho} não é um PNG`,
  )
  return { largura: buf.readUInt32BE(16), altura: buf.readUInt32BE(20), buf }
}

// decodifica o PNG e devolve pixels RGBA, para conferir o conteúdo
function decodificar(buf) {
  let tipoCor = 0
  let largura = 0
  let altura = 0
  const idat = []
  const paleta = []
  let pos = 8
  while (pos + 8 <= buf.length) {
    const tamanho = buf.readUInt32BE(pos)
    const tipo = buf.toString('ascii', pos + 4, pos + 8)
    const dados = buf.subarray(pos + 8, pos + 8 + tamanho)
    if (tipo === 'IHDR') {
      largura = dados.readUInt32BE(0)
      altura = dados.readUInt32BE(4)
      tipoCor = dados[9]
    } else if (tipo === 'PLTE') {
      paleta.push(Buffer.from(dados))
    } else if (tipo === 'IDAT') {
      idat.push(Buffer.from(dados))
    } else if (tipo === 'IEND') break
    pos += 12 + tamanho
  }
  const canais = tipoCor === 6 ? 4 : tipoCor === 2 ? 3 : tipoCor === 3 ? 1 : 1
  const cru = zlib.inflateSync(Buffer.concat(idat))
  const passos = largura * canais
  const anterior = Buffer.alloc(passos)
  const pixels = Buffer.alloc(largura * altura * 4)
  let p = 0
  for (let y = 0; y < altura; y++) {
    const filtro = cru[p++]
    const atual = Buffer.from(cru.subarray(p, p + passos))
    p += passos
    for (let i = 0; i < passos; i++) {
      const a = i >= canais ? atual[i - canais] : 0
      const b = anterior[i]
      const c = i >= canais ? anterior[i - canais] : 0
      let valor = atual[i]
      switch (filtro) {
        case 1: valor += a; break
        case 2: valor += b; break
        case 3: valor += (a + b) >> 1; break
        case 4: {
          const pa = Math.abs(b - c)
          const pb = Math.abs(a - c)
          const pc = Math.abs(a + b - 2 * c)
          valor += pa <= pb && pa <= pc ? a : pb <= pc ? b : c
          break
        }
      }
      atual[i] = valor & 0xff
    }
    anterior.set(atual)
    for (let x = 0; x < largura; x++) {
      const o = (y * largura + x) * 4
      if (tipoCor === 6) {
        pixels[o] = atual[x * 4]
        pixels[o + 1] = atual[x * 4 + 1]
        pixels[o + 2] = atual[x * 4 + 2]
        pixels[o + 3] = atual[x * 4 + 3]
      } else if (tipoCor === 2) {
        pixels[o] = atual[x * 3]
        pixels[o + 1] = atual[x * 3 + 1]
        pixels[o + 2] = atual[x * 3 + 2]
        pixels[o + 3] = 255
      } else if (tipoCor === 0) {
        pixels[o] = pixels[o + 1] = pixels[o + 2] = atual[x]
        pixels[o + 3] = 255
      } else {
        const idx = atual[x]
        pixels[o] = paleta[0][idx * 3]
        pixels[o + 1] = paleta[0][idx * 3 + 1]
        pixels[o + 2] = paleta[0][idx * 3 + 2]
        pixels[o + 3] = 255
      }
    }
  }
  return { largura, altura, pixels }
}

test('os três PNGs existem e têm as dimensões declaradas', () => {
  for (const [nome, tamanho] of [
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-maskable-512.png', 512],
  ]) {
    const { largura, altura } = dimensoes(path.join(DIRETORIO, nome))
    assert.equal(largura, tamanho, `${nome}: largura`)
    assert.equal(altura, tamanho, `${nome}: altura`)
  }
})

test('nenhum SVG de ícone PWA sobrou em public/icons', () => {
  const restantes = fs.readdirSync(DIRETORIO).filter((f) => f.endsWith('.svg'))
  assert.deepEqual(restantes, [])
})

test('manifest e index.html apontam para os PNGs', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(RAIZ, 'public', 'manifest.webmanifest'), 'utf8'))
  const origens = manifest.icons.map((i) => i.src)
  assert.deepEqual(origens, [
    '/icons/icon-192.png',
    '/icons/icon-512.png',
    '/icons/icon-maskable-512.png',
  ])
  assert.ok(manifest.icons.every((i) => i.type === 'image/png'))

  const html = fs.readFileSync(path.join(RAIZ, 'index.html'), 'utf8')
  assert.match(html, /rel="apple-touch-icon" href="\/icons\/icon-192\.png"/)
})

test('icon-512 tem a arte marrom da logo (não vazia, com o marrom dominante)', () => {
  const { largura, altura, pixels } = decodificar(fs.readFileSync(path.join(DIRETORIO, 'icon-512.png')))
  let opacos = 0
  let marrons = 0
  for (let i = 0; i < largura * altura; i++) {
    const o = i * 4
    if (pixels[o + 3] > 200) {
      opacos++
      // marrom da logo: R bem maior que G e B
      if (pixels[o] > 100 && pixels[o] > pixels[o + 1] * 1.8 && pixels[o] > pixels[o + 2] * 1.8) {
        marrons++
      }
    }
  }
  assert.ok(opacos > largura * altura * 0.5, 'arte ocupa pouco do quadro')
  assert.ok(marrons > largura * altura * 0.2, 'marrom da logo não é a cor dominante')
})

test('icon-maskable-512 é totalmente opaco (fundo marrom sólido)', () => {
  const { largura, altura, pixels } = decodificar(
    fs.readFileSync(path.join(DIRETORIO, 'icon-maskable-512.png')),
  )
  for (let i = 0; i < largura * altura; i++) {
    assert.equal(pixels[i * 4 + 3], 255, `pixel ${i} não é opaco`)
  }
})
