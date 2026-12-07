// Contrato do pacote browser-extension (espelha packages/calendar/test/package.contract.test.js).
// Garante o formato que o kernel exige: nome sem scope, main index.js na
// raiz, e as 6 tools declaradas com @register_tool no index.js da raiz.
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');

test('contrato: nome sem scope e main index.js na raiz', () => {
  assert.equal(pkg.name, 'browser-extension');
  assert.equal(pkg.main, 'index.js');
  assert.deepEqual(pkg.runtime.provides.tools, [
    'browser_navigate',
    'browser_read_page',
    'browser_click',
    'browser_type',
    'browser_screenshot',
    'browser_list_extensions',
  ]);
});

test('contrato: as 6 tools têm @register_tool no index.js', () => {
  for (const tool of pkg.runtime.provides.tools) {
    assert.match(index, new RegExp(`@register_tool ${tool}`), tool);
    assert.match(index, new RegExp(`export function ${tool}\\(`), tool);
  }
});

test('contrato: rota @stream em src/routes.js e sem attachTransport', () => {
  const routes = readFileSync(new URL('../src/routes.js', import.meta.url), 'utf8');
  // A implementação vive em src/routes.js mas o REGISTO da rota vive só
  // em routes.js na raiz: se src também tivesse a tag JSDoc, o kernel
  // montaria o canal duas vezes e cada frame seria tratado em duplicado.
  // (A menção em prosa no cabeçalho do ficheiro não conta: só conta a
  // tag dentro de um bloco JSDoc, linha a começar por "* @register_router".)
  assert.doesNotMatch(routes, /^\s*\*\s*@register_router/m);
  assert.match(routes, /export async function router_link\(ws, context, msg\)/);
  const srcIndex = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const transport = readFileSync(new URL('../src/transport.js', import.meta.url), 'utf8');
  // Código, não comentários: nenhum uso/chamada de attachTransport,
  // nenhum endpoint /extension (só o canal /ws em routes.js).
  assert.doesNotMatch(routes, /attachTransport\s*\(/);
  assert.doesNotMatch(srcIndex, /attachTransport\s*\(/);
  assert.doesNotMatch(transport, /export function attachTransport/);
  assert.doesNotMatch(transport, /EXTENSION_ENDPOINT/);
  assert.doesNotMatch(transport, /wss:\/\/thinkiac\.cloud\/extension/);
});

test('contrato: routes.js na raiz do pacote (convenção hermes/terminal)', () => {
  const rootRoutes = readFileSync(new URL('../routes.js', import.meta.url), 'utf8');
  assert.match(rootRoutes, /@register_router link/);
  assert.match(rootRoutes, /@stream/);
  assert.match(rootRoutes, /@direction bidirectional/);
  assert.match(rootRoutes, /@channel browser-extension:link/);
  assert.match(rootRoutes, /export async function router_link\(ws, context, msg\)/);
  assert.match(rootRoutes, /from '\.\/src\/routes\.js'/);
});
