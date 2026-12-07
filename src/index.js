// packages/browser-extension/src/index.js
// Entrada do pacote browser-extension.
//
// Segue a convenção dos outros pacotes (calendar, tasks): ESM, sem
// dependências externas. O estado vivo é criado por instância no
// onBoot — nunca em `let` solto no módulo, porque o runtime pode
// reexecutar este ficheiro várias vezes no mesmo processo.
//
// O pacote NÃO contém a extensão Chrome (repo ThinkIac/chrome-extension).
// Ele é o lado do servidor: regista as tools browser.* no kernel, guarda
// o registo de extensões ligadas e expõe a API do painel.
//
// Transporte: rota @stream nativa (routes.js na raiz, router_link,
// canal 'browser-extension:link' no hub /ws do kernel). NÃO há
// attachTransport nem endpoint /extension — o kernel descobre a rota
// pelo JSDoc e o onBoot não recebe (nem precisa de) nenhum servidor
// WebSocket. A instância liga o seu registry/runTool à rota com
// bindLinkRouterDeps, para o router_link usar as deps certas quando o
// contexto do kernel não as trouxer.

import { ExtensionRegistry } from './transport.js';
import { router_link, bindLinkRouterDeps, STREAM_CHANNEL } from './routes.js';
import { TOOL_DEFS, createToolRunner } from './tools.js';
import { createPanelApi, createActivityLog } from './panel-api.js';
import { DEDICATED_SESSION_ID } from './governance.js';

export const PACKAGE_NAME = 'browser-extension';
export const PACKAGE_VERSION = '0.1.0';
export const TOOLS = TOOL_DEFS.map((t) => t.name);
export { DEDICATED_SESSION_ID, router_link, STREAM_CHANNEL };

/**
 * Cria a instância do pacote. `host` é o objeto do kernel (opcional
 * fora do runtime): { registerTool(def, handler), dispatchEvent, router }
 * — se não houver host, a instância continua utilizável em testes e o
 * onBoot devolve as definições para registo manual.
 */
export function createBrowserExtensionPackage(host = null) {
  const activityLog = createActivityLog();
  const registry = new ExtensionRegistry({
    onEvent: (name, payload) => host?.dispatchEvent?.(name, payload),
  });
  const runTool = createToolRunner({ registry, activityLog });
  const panelApi = createPanelApi({ registry, activityLog, onEvent: (n, p) => host?.dispatchEvent?.(n, p) });
  // Ligar as deps desta instância à rota @stream (a rota usa-as quando
  // o contexto do kernel não trouxer registry/runTool).
  bindLinkRouterDeps({ registry, runTool });

  let booted = false;

  async function onBoot() {
    if (booted) return api;
    booted = true;
    // Registar as tools no kernel, se o host souber fazê-lo.
    for (const def of TOOL_DEFS) {
      host?.registerTool?.(def, (args, ctx) => runTool(def.name, args, ctx));
    }
    // Nada de WebSocket aqui: a rota @stream (router_link) é descoberta
    // pelo kernel no arranque e ligada ao hub /ws existente.
    return api;
  }

  const api = {
    name: PACKAGE_NAME,
    version: PACKAGE_VERSION,
    dedicatedSession: DEDICATED_SESSION_ID,
    registry,
    activityLog,
    panelApi,
    // Pareamento: o painel gera o código (panelApi.createPairingCode) e
    // o utilizador digita-o na extensão. Atalho no nível da API.
    createPairingCode: (userId = null) => panelApi.createPairingCode(userId),
    runTool,
    tools: TOOL_DEFS,
    router_link,
    streamChannel: STREAM_CHANNEL,
    onBoot,
    // Ponto de extensão para o router do kernel (rotas do painel).
    routes: {
      'GET /browser-extension/extensions': () => panelApi.listExtensions(),
      'POST /browser-extension/pairing-code': (body) =>
        panelApi.createPairingCode(body?.userId ?? null),
      'POST /browser-extension/extensions/approve': (body) =>
        panelApi.approveExtension(body.sessionId, { policy: body.policy, approvedBy: body.approvedBy }),
      'POST /browser-extension/extensions/revoke': (body) =>
        panelApi.revokeExtension(body.sessionId, { revokedBy: body.revokedBy }),
      'GET /browser-extension/extensions/:id/log': ({ id }) => panelApi.extensionActivityLog(id),
    },
  };
  return api;
}

export default createBrowserExtensionPackage;
