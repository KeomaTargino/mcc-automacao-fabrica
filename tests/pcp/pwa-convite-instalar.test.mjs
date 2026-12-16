// tests/pcp/pwa-convite-instalar.test.mjs — convite para instalar o app (PWA)
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  conviteParaMostrar,
  dispensadoRecentemente,
  ehSafariIos,
  plataformaDe,
} from '../../src/lib/pwa/instalacao.ts'

const base = {
  instalado: false,
  dispensadoRecente: false,
  temPedido: false,
  plataforma: 'android',
  safariIos: false,
  esperouPedido: false,
}

test('instalado ou dispensado há pouco: nenhum convite', () => {
  assert.equal(conviteParaMostrar({ ...base, instalado: true, temPedido: true }), null)
  assert.equal(conviteParaMostrar({ ...base, dispensadoRecente: true, temPedido: true }), null)
})

test('navegador ofereceu o pedido: botão Instalar (qualquer plataforma)', () => {
  assert.equal(conviteParaMostrar({ ...base, temPedido: true }), 'botao')
  assert.equal(conviteParaMostrar({ ...base, temPedido: true, plataforma: 'desktop' }), 'botao')
})

test('iPhone: passo a passo só no Safari', () => {
  assert.equal(conviteParaMostrar({ ...base, plataforma: 'ios', safariIos: true }), 'ios')
  assert.equal(conviteParaMostrar({ ...base, plataforma: 'ios', safariIos: false }), null)
})

test('Android sem pedido: passo a passo do menu só depois da espera', () => {
  assert.equal(conviteParaMostrar({ ...base }), null)
  assert.equal(conviteParaMostrar({ ...base, esperouPedido: true }), 'android_manual')
})

test('computador sem pedido: nenhum convite', () => {
  assert.equal(conviteParaMostrar({ ...base, plataforma: 'desktop', esperouPedido: true }), null)
})

test('dispensa vale 7 dias', () => {
  const agora = Date.UTC(2026, 11, 16)
  assert.equal(dispensadoRecentemente(agora, null), false)
  assert.equal(dispensadoRecentemente(agora, 'lixo'), false)
  assert.equal(dispensadoRecentemente(agora, String(agora - 6 * 86400000)), true)
  assert.equal(dispensadoRecentemente(agora, String(agora - 8 * 86400000)), false)
})

test('plataforma e Safari do iPhone pelo agente do navegador', () => {
  const iphoneSafari =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1'
  const iphoneChrome =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1'
  const ipadNovo =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15'
  const android =
    'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36'
  assert.equal(plataformaDe(iphoneSafari, 5), 'ios')
  assert.equal(plataformaDe(ipadNovo, 5), 'ios')
  assert.equal(plataformaDe(ipadNovo, 0), 'desktop')
  assert.equal(plataformaDe(android, 5), 'android')
  assert.equal(ehSafariIos(iphoneSafari), true)
  assert.equal(ehSafariIos(iphoneChrome), false)
})
