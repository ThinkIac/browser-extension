// Testes do pareamento gerado pelo painel (decisão do João: o painel
// gera o código e o utilizador digita-o na extensão).
// Cobrem: createPairingCode devolve 6 dígitos + expiresAt, o código é
// consumido uma só vez, o segundo uso falha e o código expirado falha.
// node:test, sem rede, sem Runtime.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ExtensionRegistry, PAIRING_CODE_TTL_MS } from '../src/transport.js';
import { createPanelApi } from '../src/panel-api.js';

function setup() {
  let nowMs = 1_700_000_000_000;
  const now = () => nowMs;
  const registry = new ExtensionRegistry({ now });
  const panelApi = createPanelApi({ registry, now });
  return { registry, panelApi, advance: (ms) => { nowMs += ms; } };
}

test('pairing: createPairingCode devolve 6 dígitos e expiresAt = agora + 10 min', () => {
  const { panelApi } = setup();
  const { code, expiresAt } = panelApi.createPairingCode('u1');
  assert.match(code, /^\d{6}$/);
  assert.equal(expiresAt, 1_700_000_000_000 + PAIRING_CODE_TTL_MS);
  assert.equal(PAIRING_CODE_TTL_MS, 10 * 60 * 1000);
});

test('pairing: o código é consumido uma só vez; o segundo uso falha', () => {
  const { registry, panelApi } = setup();
  const { code } = panelApi.createPairingCode('u1');
  const first = registry.consumePairingCode(code, 'u1');
  assert.equal(first.ok, true);
  assert.equal(first.userId, 'u1');
  const second = registry.consumePairingCode(code, 'u1');
  assert.equal(second.ok, false);
  assert.match(second.reason, /desconhecido/i);
});

test('pairing: código expirado falha (e também só pode ser tentado uma vez)', () => {
  const { registry, panelApi, advance } = setup();
  const { code } = panelApi.createPairingCode('u1');
  advance(PAIRING_CODE_TTL_MS + 1000);
  const res = registry.consumePairingCode(code, 'u1');
  assert.equal(res.ok, false);
  assert.match(res.reason, /expirado/i);
  // Já foi apagado ao consumir: nem como "expirado" volta a aparecer.
  assert.equal(registry.consumePairingCode(code, 'u1').ok, false);
});

test('pairing: código de outro utilizador falha', () => {
  const { registry, panelApi } = setup();
  const { code } = panelApi.createPairingCode('u1');
  const res = registry.consumePairingCode(code, 'u2');
  assert.equal(res.ok, false);
  assert.match(res.reason, /outro utilizador/i);
});

test('pairing: dois códigos gerados são diferentes e independentes', () => {
  const { registry, panelApi } = setup();
  const a = panelApi.createPairingCode('u1');
  const b = panelApi.createPairingCode('u1');
  assert.notEqual(a.code, b.code);
  assert.equal(registry.consumePairingCode(a.code, 'u1').ok, true);
  assert.equal(registry.consumePairingCode(b.code, 'u1').ok, true);
});
