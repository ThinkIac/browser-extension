// Testes do pacote browser-extension — node:test, sem rede, sem runtime.
// Cobrem registo, pareamento, validação de schema, timeout e governança
// com funções puras e uma ligação mock (só `send`), nunca um WebSocket real.
import assert from 'node:assert/strict';
import test from 'node:test';

import { ExtensionRegistry, generatePairingCode } from '../src/transport.js';
import { createToolRunner, getToolDef } from '../src/tools.js';
import { checkPolicy } from '../src/governance.js';
import { createBrowserExtensionPackage } from '../src/index.js';

// Ligação mock: responde de imediato com um result, via handleMessage.
function echoConnection(registry, sessionId, result = { ok: true }) {
  return {
    sent: [],
    send(text) {
      this.sent.push(text);
      const msg = JSON.parse(text);
      registry.handleMessage(sessionId, JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    },
  };
}

test('registry: add, list e remove uma extensão ligada', () => {
  const registry = new ExtensionRegistry();
  const conn = { send: () => {} };
  registry.add('ext-1', conn, { userId: 'u1' });
  assert.equal(registry.isConnected('ext-1'), true);
  assert.equal(registry.list().length, 1);
  assert.equal(registry.list()[0].userId, 'u1');
  assert.equal(registry.remove('ext-1'), true);
  assert.equal(registry.isConnected('ext-1'), false);
  assert.equal(registry.remove('ext-1'), false);
});

test('pareamento: código de 6 dígitos, uso único e expiração', () => {
  let now = 1_000_000;
  const registry = new ExtensionRegistry({ now: () => now });
  const code = registry.createPairingCode('u1');
  assert.match(code, /^\d{6}$/);
  assert.equal(generatePairingCode().length, 6);
  assert.deepEqual(registry.consumePairingCode(code, 'u1'), { ok: true, userId: 'u1' });
  assert.equal(registry.consumePairingCode(code, 'u1').ok, false, 'código não pode ser reutilizado');

  const code2 = registry.createPairingCode('u1');
  now += 11 * 60 * 1000; // 11 min depois: expirado (TTL 10 min)
  assert.equal(registry.consumePairingCode(code2, 'u1').ok, false);
});

test('tools: schema rejeita args inválidos e tool desconhecida', async () => {
  const registry = new ExtensionRegistry();
  const runTool = createToolRunner({ registry });
  assert.ok(getToolDef('browser.navigate'));
  await assert.rejects(runTool('browser.navigate', { sessionId: 'ext-1' }), /"url" é obrigatório/);
  await assert.rejects(
    runTool('browser.navigate', { sessionId: 'ext-1', url: 'ftp://x' }),
    /http:\/\/ ou https:\/\//,
  );
  await assert.rejects(runTool('browser.click', { sessionId: 'ext-1' }), /selector/);
  await assert.rejects(runTool('browser.voar', {}), /desconhecida/);
});

test('tools: read_page encaminha para a extensão e devolve o result', async () => {
  const registry = new ExtensionRegistry();
  const runTool = createToolRunner({ registry });
  const conn = echoConnection(registry, 'ext-1', { title: 'Olá', url: 'https://exemplo.test' });
  registry.add('ext-1', conn, { userId: 'u1' });
  const out = await runTool('browser.read_page', { sessionId: 'ext-1' });
  assert.equal(out.title, 'Olá');
  assert.equal(conn.sent.length, 1);
  assert.equal(JSON.parse(conn.sent[0]).method, 'page.read');
});

test('governança: escrita pede aprovação, leitura passa, senha é BLOCKED', async () => {
  // Política por omissão (semi): escrita sem approved → APPROVAL_REQUIRED.
  const r = checkPolicy('browser.click', { selector: 'button' }, { mode: 'semi' });
  assert.equal(r.requiresApproval, true);
  assert.equal(checkPolicy('browser.read_page', {}, {}).requiresApproval, false);
  assert.equal(checkPolicy('browser.type', { field: 'password' }, { mode: 'auto' }).allowed, false);

  const registry = new ExtensionRegistry();
  const runTool = createToolRunner({ registry });
  registry.add('ext-1', echoConnection(registry, 'ext-1'), { userId: 'u1' });
  await assert.rejects(runTool('browser.click', { sessionId: 'ext-1', selector: 'button' }), (err) => {
    assert.equal(err.code, 'APPROVAL_REQUIRED');
    return true;
  });
  // Com política auto + approved, a escrita avança.
  const out = await runTool(
    'browser.click',
    { sessionId: 'ext-1', selector: 'button' },
    { sessionPolicy: { mode: 'auto' } },
  );
  assert.equal(out.ok, true);
});

test('transporte: chamada sem resposta rejeita em timeout', async () => {
  const registry = new ExtensionRegistry();
  const runTool = createToolRunner({ registry });
  registry.add('ext-1', { send: () => {} }, { userId: 'u1' }); // nunca responde
  await assert.rejects(
    runTool('browser.read_page', { sessionId: 'ext-1' }, { timeoutMs: 50 }),
    /Tempo limite/,
  );
});

test('pacote: onBoot regista as 6 tools no host e expõe o painel', async () => {
  const registered = [];
  const pkg = createBrowserExtensionPackage({
    registerTool: (def, handler) => registered.push(def.name),
    dispatchEvent: () => {},
  });
  await pkg.onBoot();
  assert.deepEqual(registered.sort(), [
    'browser.click',
    'browser.list_extensions',
    'browser.navigate',
    'browser.read_page',
    'browser.screenshot',
    'browser.type',
  ]);
  assert.equal(pkg.panelApi.listExtensions().length, 0);
});
