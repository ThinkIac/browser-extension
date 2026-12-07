// packages/browser-extension/index.js
// Entrada do pacote browser-extension (main do package.json).
//
// Convenção ThinkIac (ver packages/calendar/index.js): o kernel descobre
// as tools a partir das funções exportadas com `@register_tool` em JSDoc
// dentro do corpo da função. O nome da tool é o nome da função, por isso
// as tools usam underscore (browser_navigate), como calendar_createEvent.
// Os nomes com ponto (browser.navigate) só existem dentro do pacote,
// como nomes internos em src/tools.js (TOOL_DEFS) e no mapa para os
// métodos page.* da extensão.
//
// Cada função delega para a instância singleton do pacote, que guarda
// o registo de extensões ligadas. O input chega achatado (data.* ou
// plano), como no calendar — `pick` resolve os dois formatos.

import { createBrowserExtensionPackage } from './src/index.js';
import { router_link, STREAM_CHANNEL } from './src/routes.js';

const pkg = createBrowserExtensionPackage();
export const registry = pkg.registry;
export const panelApi = pkg.panelApi;
export const runTool = pkg.runTool;
export { createBrowserExtensionPackage, router_link, STREAM_CHANNEL };

function pick(flat, key) {
  const f = flat ?? {};
  return f[`data.${key}`] ?? f[key] ?? f.data?.[key];
}

function argsFor(flat, keys) {
  const out = {};
  for (const k of keys) {
    const v = pick(flat, k);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function browser_navigate(input) {
  /**
   * @register_tool browser_navigate
   * @description Navega a aba da extensão para uma URL. Escrita: exige aprovação salvo política auto.
   * @param {string} data.sessionId - Sessão da extensão ligada.
   * @param {string} data.url - URL http(s) de destino.
   */
  return pkg.runTool('browser.navigate', argsFor(input, ['sessionId', 'url']));
}

export function browser_read_page(input) {
  /**
   * @register_tool browser_read_page
   * @description Lê a página atual da extensão: título, URL, texto visível, títulos e links.
   * @param {string} data.sessionId - Sessão da extensão ligada.
   * @param {number?} data.maxChars - Máximo de caracteres de texto (por omissão 12000).
   */
  return pkg.runTool('browser.read_page', argsFor(input, ['sessionId', 'maxChars']));
}

export function browser_click(input) {
  /**
   * @register_tool browser_click
   * @description Clica num elemento da página, por seletor CSS ou texto visível. Escrita.
   * @param {string} data.sessionId - Sessão da extensão ligada.
   * @param {string?} data.selector - Seletor CSS do elemento.
   * @param {string?} data.text - Texto visível do elemento (alternativa ao seletor).
   * @param {string?} data.label - Rótulo usado pela governança (ex.: texto do botão).
   */
  return pkg.runTool('browser.click', argsFor(input, ['sessionId', 'selector', 'text', 'label']));
}

export function browser_type(input) {
  /**
   * @register_tool browser_type
   * @description Escreve texto num campo da página. Escrita. Nunca usar em campos de senha.
   * @param {string} data.sessionId - Sessão da extensão ligada.
   * @param {string} data.selector - Seletor CSS do campo.
   * @param {string} data.text - Texto a escrever.
   * @param {string?} data.field - Nome/tipo do campo, para a regra BLOCKED.
   * @param {string?} data.label - Rótulo do campo.
   */
  return pkg.runTool('browser.type', argsFor(input, ['sessionId', 'selector', 'text', 'field', 'label']));
}

export function browser_screenshot(input) {
  /**
   * @register_tool browser_screenshot
   * @description Captura a área visível da aba como imagem (data URL PNG). Leitura.
   * @param {string} data.sessionId - Sessão da extensão ligada.
   */
  return pkg.runTool('browser.screenshot', argsFor(input, ['sessionId']));
}

export function browser_list_extensions() {
  /**
   * @register_tool browser_list_extensions
   * @description Lista as extensões Chrome ligadas a este Runtime (sessão, utilizador, aba atual).
   */
  return pkg.runTool('browser.list_extensions', {});
}

export default pkg;
