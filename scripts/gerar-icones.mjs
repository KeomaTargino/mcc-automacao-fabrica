// Gera os ícones do PWA em public/icons/ a partir da logo salva em src/assets/.
// Idempotente: se os três PNGs já existem e são PNGs válidos com as dimensões
// certas, pula a geração; senão gera (ou regenera) a partir da logo.
//
// Rodar com: node scripts/gerar-icones.mjs
// (o package.json e o vite.config.ts são protegidos contra edição por IA, então
// o hook automático de build precisa ser adicionado manualmente — ver pending)
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const raiz = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const LOGO = path.join(raiz, 'src/assets/d324de0a7c1e725df5412e838665510cbee16dmv2-2d41f.png')
const DEST = path.join(raiz, 'public/icons')

// ---------- codec PNG ----------

// RGBA 8 bits
function decodePng(buf) {
  const assinatura = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  if (!buf.subarray(0, 8).equals(assinatura)) throw new Error('arquivo não é um PNG')
  let largura = 0
  let altura = 0
  let tipoCor = 0
  const idat = []
  let paleta = Buffer.alloc(0)
  let transparencias = Buffer.alloc(0)

  let pos = 8
  while (pos + 8 <= buf.length) {
    const tamanho = buf.readUInt32BE(pos)
    const tipo = buf.toString('ascii', pos + 4, pos + 8)
    const dados = buf.subarray(pos + 8, pos + 8 + tamanho)
    if (tipo === 'IHDR') {
      largura = dados.readUInt32BE(0)
      altura = dados.readUInt32BE(4)
      const bits = dados[8]
      tipoCor = dados[9]
      if (bits !== 8) throw new Error(`profundidade ${bits} não suportada (esperado 8 bits)`)
      if (dados[12] !== 0) throw new Error('entrelaçamento não suportado')
    } else if (tipo === 'PLTE') {
      paleta = Buffer.from(dados)
    } else if (tipo === 'tRNS') {
      transparencias = Buffer.from(dados)
    } else if (tipo === 'IDAT') {
      idat.push(Buffer.from(dados))
    } else if (tipo === 'IEND') {
      break
    }
    pos += 12 + tamanho
  }

  const canais = tipoCor === 6 ? 4 : tipoCor === 2 ? 3 : tipoCor === 3 ? 1 : tipoCor === 0 ? 1 : 0
  if (canais === 0) throw new Error(`tipo de cor ${tipoCor} não suportado`)

  const cru = zlib.inflateSync(Buffer.concat(idat))
  const bpp = canais
  const stride = largura * bpp
  const pixels = Buffer.alloc(largura * altura * 4)

  const anterior = Buffer.alloc(stride)
  let p = 0
  for (let y = 0; y < altura; y++) {
    const filtro = cru[p++]
    const atual = Buffer.from(cru.subarray(p, p + stride))
    p += stride
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? atual[i - bpp] : 0
      const b = anterior[i]
      const c = i >= bpp ? anterior[i - bpp] : 0
      let valor = atual[i]
      switch (filtro) {
        case 1:
          valor += a
          break
        case 2:
          valor += b
          break
        case 3:
          valor += (a + b) >> 1
          break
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
        pixels[o] = paleta[idx * 3]
        pixels[o + 1] = paleta[idx * 3 + 1]
        pixels[o + 2] = paleta[idx * 3 + 2]
        pixels[o + 3] = idx < transparencias.length ? transparencias[idx] : 255
      }
    }
  }
  return { largura, altura, pixels }
}

function crc32(chunk) {
  let crc = -1
  for (const byte of chunk) {
    let c = (crc ^ byte) & 0xff
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    crc = (crc >>> 8) ^ c
  }
  return (crc ^ -1) >>> 0
}

function chunk(tipo, dados) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(dados.length)
  const corpo = Buffer.concat([Buffer.from(tipo, 'ascii'), dados])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(corpo))
  return Buffer.concat([len, corpo, crc])
}

function encodePng(img) {
  const { largura, altura, pixels } = img
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(largura, 0)
  ihdr.writeUInt32BE(altura, 4)
  ihdr[8] = 8 // profundidade
  ihdr[9] = 6 // RGBA
  const cru = Buffer.alloc((largura * 4 + 1) * altura)
  for (let y = 0; y < altura; y++) {
    cru[y * (largura * 4 + 1)] = 0 // filtro 0
    pixels.copy(cru, y * (largura * 4 + 1) + 1, y * largura * 4, (y + 1) * largura * 4)
  }
  const idat = zlib.deflateSync(cru, { level: 9 })
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ---------- utilitários de imagem ----------

// Amostragem de área (box filter), com peso pelo alfa — evita serrilhado.
function redimensionar(img, nl, na) {
  const { largura, altura, pixels } = img
  const saida = Buffer.alloc(nl * na * 4)
  for (let y = 0; y < na; y++) {
    const y0 = Math.floor((y * altura) / na)
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * altura) / na))
    for (let x = 0; x < nl; x++) {
      const x0 = Math.floor((x * largura) / nl)
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * largura) / nl))
      let r = 0,
        g = 0,
        b = 0,
        somaAlfa = 0,
        n = 0
      for (let sy = y0; sy < y1 && sy < altura; sy++) {
        for (let sx = x0; sx < x1 && sx < largura; sx++) {
          const o = (sy * largura + sx) * 4
          const alfa = pixels[o + 3] / 255
          r += pixels[o] * alfa
          g += pixels[o + 1] * alfa
          b += pixels[o + 2] * alfa
          somaAlfa += alfa
          n++
        }
      }
      const d = (y * nl + x) * 4
      if (somaAlfa > 0) {
        saida[d] = Math.round(r / somaAlfa)
        saida[d + 1] = Math.round(g / somaAlfa)
        saida[d + 2] = Math.round(b / somaAlfa)
        saida[d + 3] = Math.round((somaAlfa / n) * 255)
      }
    }
  }
  return { largura: nl, altura: na, pixels: saida }
}

// Extrai da imagem o quadrado da arte (bounding box do alfa, centralizada no
// conteúdo), redimensiona por amostragem de área para tamanhoFinal * escala e
// centra no quadro final. Fundo: cor sólida ou transparente.
function comporSaida(img, tamanhoFinal, escala, fundo) {
  const { largura, altura, pixels } = img
  let minX = largura,
    minY = altura,
    maxX = -1,
    maxY = -1
  for (let y = 0; y < altura; y++) {
    for (let x = 0; x < largura; x++) {
      if (pixels[(y * largura + x) * 4 + 3] > 16) {
        if (x < minX) minX = x
        if (x > maxX) maxX = x
        if (y < minY) minY = y
        if (y > maxY) maxY = y
      }
    }
  }
  if (maxX < 0) throw new Error('a logo está totalmente transparente')

  const larguraArte = maxX - minX + 1
  const alturaArte = maxY - minY + 1
  const ladoArte = Math.max(larguraArte, alturaArte)
  const cx = (minX + maxX + 1) / 2
  const cy = (minY + maxY + 1) / 2
  let x0 = Math.round(cx - ladoArte / 2)
  let y0 = Math.round(cy - ladoArte / 2)
  let x1 = x0 + ladoArte
  let y1 = y0 + ladoArte

  // mantém o recorte dentro dos limites da imagem original
  if (x0 < 0) {
    x1 -= x0
    x0 = 0
  }
  if (y0 < 0) {
    y1 -= y0
    y0 = 0
  }
  if (x1 > largura) {
    x0 -= x1 - largura
    x1 = largura
  }
  if (y1 > altura) {
    y0 -= y1 - altura
    y1 = altura
  }

  const ladoSaida = Math.round(tamanhoFinal * escala)
  const offset = Math.floor((tamanhoFinal - ladoSaida) / 2)

  // recorte quadrado da arte
  const recorte = Buffer.alloc(ladoArte * ladoArte * 4)
  for (let y = 0; y < ladoArte; y++) {
    const sy = y0 + y
    if (sy < 0 || sy >= altura) continue
    for (let x = 0; x < ladoArte; x++) {
      const sx = x0 + x
      if (sx < 0 || sx >= largura) continue
      const o = (sy * largura + sx) * 4
      const d = (y * ladoArte + x) * 4
      recorte[d] = pixels[o]
      recorte[d + 1] = pixels[o + 1]
      recorte[d + 2] = pixels[o + 2]
      recorte[d + 3] = pixels[o + 3]
    }
  }

  const arte = redimensionar(
    { largura: ladoArte, altura: ladoArte, pixels: recorte },
    ladoSaida,
    ladoSaida,
  )

  const saida = Buffer.alloc(tamanhoFinal * tamanhoFinal * 4)
  if (fundo) {
    for (let i = 0; i < tamanhoFinal * tamanhoFinal; i++) {
      saida[i * 4] = fundo[0]
      saida[i * 4 + 1] = fundo[1]
      saida[i * 4 + 2] = fundo[2]
      saida[i * 4 + 3] = 255
    }
  }

  for (let y = 0; y < ladoSaida; y++) {
    for (let x = 0; x < ladoSaida; x++) {
      const o = (y * ladoSaida + x) * 4
      const d = ((y + offset) * tamanhoFinal + (x + offset)) * 4
      const alfa = arte.pixels[o + 3] / 255
      if (fundo) {
        saida[d] = Math.round(arte.pixels[o] * alfa + saida[d] * (1 - alfa))
        saida[d + 1] = Math.round(arte.pixels[o + 1] * alfa + saida[d + 1] * (1 - alfa))
        saida[d + 2] = Math.round(arte.pixels[o + 2] * alfa + saida[d + 2] * (1 - alfa))
        saida[d + 3] = 255
      } else {
        saida[d] = arte.pixels[o]
        saida[d + 1] = arte.pixels[o + 1]
        saida[d + 2] = arte.pixels[o + 2]
        saida[d + 3] = arte.pixels[o + 3]
      }
    }
  }
  return { largura: tamanhoFinal, altura: tamanhoFinal, pixels: saida }
}

// Cor de fundo do maskable: o primeiro pixel opaco da logo (o marrom do círculo).
function corDeFundo(img) {
  for (let i = 0; i < img.largura * img.altura; i++) {
    if (img.pixels[i * 4 + 3] > 200) {
      return [img.pixels[i * 4], img.pixels[i * 4 + 1], img.pixels[i * 4 + 2]]
    }
  }
  throw new Error('nenhum pixel opaco encontrado na logo')
}

// ---------- idempotência ----------

const ALVOS = [
  { nome: 'icon-192.png', tamanho: 192 },
  { nome: 'icon-512.png', tamanho: 512 },
  { nome: 'icon-maskable-512.png', tamanho: 512 },
]

// PNG válido (assinatura + IHDR) com as dimensões esperadas.
export function pngValido(caminho, tamanho) {
  try {
    const b = fs.readFileSync(caminho)
    if (b.length < 24) return false
    const assinatura = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    if (!b.subarray(0, 8).equals(assinatura)) return false
    if (b.toString('ascii', 12, 16) !== 'IHDR') return false
    return b.readUInt32BE(16) === tamanho && b.readUInt32BE(20) === tamanho
  } catch {
    return false
  }
}

export function tudoValido() {
  return ALVOS.every(({ nome, tamanho }) => pngValido(path.join(DEST, nome), tamanho))
}

// ---------- geração ----------

export function gerar() {
  if (!fs.existsSync(LOGO)) {
    throw new Error(`logo não encontrada: ${LOGO}`)
  }
  const logo = decodePng(fs.readFileSync(LOGO))
  console.log(`[icones] logo lida: ${logo.largura}x${logo.altura}`)

  fs.mkdirSync(DEST, { recursive: true })

  // icon-192 e icon-512: arte ocupando ~96% do quadro, fundo transparente
  for (const { tamanho } of ALVOS.filter((a) => a.nome !== 'icon-maskable-512.png')) {
    const png = encodePng(comporSaida(logo, tamanho, 0.96, null))
    const destino = path.join(DEST, `icon-${tamanho}.png`)
    fs.writeFileSync(destino, png)
    console.log(`[icones] ${destino}: ${fs.statSync(destino).size} bytes`)
  }

  // maskable: arte reduzida a ~78% (zona segura), sobre o marrom escuro da própria logo
  const marrom = corDeFundo(logo)
  const png = encodePng(comporSaida(logo, 512, 0.78, marrom))
  const destino = path.join(DEST, 'icon-maskable-512.png')
  fs.writeFileSync(destino, png)
  console.log(`[icones] ${destino}: ${fs.statSync(destino).size} bytes`)

  // autoverificação: relê cada PNG gerado e confere dimensões
  for (const { nome, tamanho } of ALVOS) {
    const conferido = decodePng(fs.readFileSync(path.join(DEST, nome)))
    if (conferido.largura !== tamanho || conferido.altura !== tamanho) {
      throw new Error(`${nome}: dimensão inesperada ${conferido.largura}x${conferido.altura}`)
    }
    console.log(`[icones] ${nome}: OK (${tamanho}x${tamanho})`)
  }
}

// CLI: node scripts/gerar-icones.mjs
const ehCli = process.argv[1] && /gerar-icones\.mjs$/.test(process.argv[1])

if (ehCli) {
  if (tudoValido()) {
    console.log('[icones] PNGs já existem e são válidos — nada a fazer')
  } else {
    gerar()
  }
}
