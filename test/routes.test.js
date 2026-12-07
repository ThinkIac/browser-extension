// Testes da rota @stream (src/routes.js) — node:test, sem rede, sem runtime.
// Cobrem: auth por código de pareamento, rejeição sem auth / código
// errado, ping/pong, e encaminhamento de respostas JSON-RPC para o
// registry (o que resolve as promises do runTool).
import assert from 'node:assert/strict';
import test from 'node:test';

import { ExtensionRegistry } from '../src/transport.js';
import { createRouterLink, STREAM_CHANNEL } from '../src/routes.js';
import { createToolRunner } from '../src/tools.js';

function mockWs() {
  return {
    sent: [],
    send(text) {
      this.sent.push(String(text));
    },
    parsed() {
      return this.sent.map((t) => JSON.parse(t));
    },
  };
}

function authedSetup() {
  const registry = new ExtensionRegistry();
  const handler = createRouterLink({ registry });
  const ws = mockWs();
  const code = registry.createPairingCode('u1');
  return { registry, handler, ws, code };
}

test('routes: canal é browser-extension:link', () => {
  assert.equal(STREAM_CHANNEL, 'browser-extension:link');
});

test('routes: auth com código válido regista a extensão e devolve session', async () => {
  const { registry, handler, ws, code } = authedSetup();
  await handler(ws, {}, { type: 'auth', code, channel: STREAM_CHANNEL });
  assert.equal(ws.sent.length, 1);
  const session = ws.parsed()[0];
  assert.equal(session.type, 'session');
  assert.equal(session.channel, STREAM_CHANNEL);
  assert.match(session.sessionId, /^ext-/);
  assert.equal(registry.isConnected(session.sessionId), true);
  assert.equal(registry.list()[0].userId, 'u1');
});

test('routes: código errado ou em falta não autentica', async () => {
  const { registry, handler, ws } = authedSetup();
  await handler(ws, {}, { type: 'auth', code: '000000', channel: STREAM_CHANNEL });
  assert.equal(ws.parsed()[0].type, 'error');
  assert.equal(registry.list().length, 0);

  const ws2 = mockWs();
  await handler(ws2, {}, { type: 'auth', channel: STREAM_CHANNEL });
  assert.equal(ws2.parsed()[0].type, 'error');
});

test('routes: código não pode ser reutilizado', async () => {
  const { registry, handler, ws, code } = authedSetup();
  await handler(ws, {}, { type: 'auth', code, channel: STREAM_CHANNEL });
  const ws2 = mockWs();
  await handler(ws2, {}, { type: 'auth', code, channel: STREAM_CHANNEL });
  assert.equal(ws2.parsed()[0].type, 'error');
  assert.equal(registry.list().length, 1);
});

test('routes: frame sem auth prévia é recusado, canal errado é ignorado', async () => {
  const { registry, handler, ws } = authedSetup();
  await handler(ws, {}, { jsonrpc: '2.0', id: 1, result: { ok: true }, channel: STREAM_CHANNEL });
  assert.equal(ws.parsed()[0].type, 'error');
  assert.equal(registry.list().length, 0);

  const ws2 = mockWs();
  await handler(ws2, {}, { type: 'ping', channel: 'outro-canal' });
  assert.equal(ws2.sent.length, 0);
});

test('routes: ping/pong após auth e resposta JSON-RPC resolve o runTool', async () => {
  const { registry, handler, ws, code } = authedSetup();
  await handler(ws, {}, { type: 'auth', code, channel: STREAM_CHANNEL });
  const sessionId = ws.parsed()[0].sessionId;

  await handler(ws, {}, { type: 'ping', channel: STREAM_CHANNEL });
  assert.equal(ws.parsed()[1].type, 'pong');
  assert.equal(ws.parsed()[1].channel, STREAM_CHANNEL);

  // O runTool envia um RPC (id 1) pela ligação; a resposta chega
  // como frame @stream e tem de resolver a promise.
  const runTool = createToolRunner({ registry });
  const promise = runTool('browser.read_page', { sessionId });
  const sent = ws.parsed().find((m) => m.jsonrpc === '2.0' && m.method === 'page.read');
  assert.ok(sent, 'runTool devolveu o RPC page.read pela ligação');
  assert.equal(sent.channel, undefined, 'o registry envia o RPC sem canal; o hub não o exige no sentido servidor->extensão');
  await handler(ws, {}, { jsonrpc: '2.0', id: sent.id, result: { title: 'Olá' }, channel: STREAM_CHANNEL });
  assert.deepEqual(await promise, { title: 'Olá' });
});

test('routes: frame inválido ou null não rebenta a ligação', async () => {
  const { registry, handler, ws } = authedSetup();
  await handler(ws, {}, null);
  await handler(ws, {}, 'não-json');
  // Tipo desconhecido sem auth prévia: responde erro, não regista nada.
  await handler(ws, {}, { type: 'desconhecido', channel: STREAM_CHANNEL });
  assert.equal(ws.sent.length, 1);
  assert.equal(ws.parsed()[0].type, 'error');
  assert.equal(registry.list().length, 0);
});
