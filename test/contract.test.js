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
