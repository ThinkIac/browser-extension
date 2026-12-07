// packages/browser-extension/src/routes.js
// Rota @stream nativa do kernel — o único ponto de entrada WebSocket.
//
// O kernel (Lógos) já tem um hub WebSocket em /ws (WsHub). Não se cria
// um segundo servidor nem um endpoint /extension: o kernel descobre
// esta rota pelo JSDoc de registo no ficheiro routes.js da raiz e
// regista-a no hub (mountStreamRoutes), despachando cada frame do canal
// 'browser-extension:link' para router_link(ws, context, msg).
// O contexto do kernel traz { pkg, sessionId, ws, osChannel } — NÃO
// traz wss nem authenticate(), e não há nenhuma função authenticate()
// do host para passar. A autenticação é o código de pareamento de
// 6 dígitos no primeiro frame, como terminal/hermes.
//
// Protocolo (todos os frames levam channel: 'browser-extension:link'):
//   extensão -> servidor, 1º frame:
//     { type: 'auth', code: '123456', channel: 'browser-extension:link' }
//   servidor -> extensão, após auth aceite:
//     { type: 'session', sessionId: 'ext-...', channel: 'browser-extension:link' }
//   servidor -> extensão, chamada JSON-RPC 2.0 (ver registry.call):
//     { jsonrpc: '2.0', id, method: 'page.read', params: {} }
//   extensão -> servidor, resposta a essa chamada:
//     { jsonrpc: '2.0', id, result: {...}, channel: 'browser-extension:link' }
//   extensão -> servidor, pedido a uma tool (sem RPC pendente):
//     { jsonrpc: '2.0', id, method: 'browser.read_page', params: {}, channel: ... }
//     -> corre via runTool e a resposta volta pelo mesmo socket.
//   ping/pong: { type: 'ping' } -> { type: 'pong' }
//
// O registry é partilhado: as tools browser.* (runTool) e esta rota
// usam o MESMO ExtensionRegistry. A instância do pacote liga as suas
// deps com bindRouterDeps({ registry, runTool }); os testes usam
// createRouterLink({ registry, runTool }) com um registry fresco.

import { ExtensionRegistry, STREAM_CHANNEL } from './transport.js';
import { createToolRunner } from './tools.js';

export { STREAM_CHANNEL };

/** Registry do handler por omissão (uma instância do pacote no runtime). */
export const routerRegistry = new ExtensionRegistry();

/** Deps ligadas pela instância do pacote (src/index.js). */
let boundDeps = null;
let boundRouterLink = null;

export function bindRouterDeps(deps) {
  boundDeps = deps ?? null;
  // O handler é criado UMA vez por instância: recriá-lo a cada frame
  // perderia o estado por ligação (WeakMap) e a autenticação.
  boundRouterLink = boundDeps?.registry ? createRouterLink(boundDeps) : null;
}

// Aliases: o nome usado noutros ficheiros do pacote é bindLinkRouterDeps.
export const bindLinkRouterDeps = bindRouterDeps;
export const LINK_CHANNEL = STREAM_CHANNEL;

function newSessionId() {
  return `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function send(ws, obj) {
  try {
    ws.send(JSON.stringify({ ...obj, channel: STREAM_CHANNEL }));
  } catch {
    // Ligação já fechada: nada a fazer.
  }
}

function parseMsg(msg) {
  if (msg == null) return null;
  if (typeof msg === 'string') {
    try {
      return JSON.parse(msg);
    } catch {
      return null;
    }
  }
  if (typeof msg !== 'object') return null;
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(msg)) {
    try {
      return JSON.parse(msg.toString());
    } catch {
      return null;
    }
  }
  return msg;
}

function normalizeArgs(a, b, c) {
  // Convenções aceites: (ws, context, msg) do kernel e (msg, ws, context).
  if (a && typeof a.send === 'function') return { ws: a, context: b, msg: c };
  return { msg: a, ws: b, context: c };
}

/**
 * Cria um handler de rota @stream ligado a um registry (e runTool)
 * dados. Sem argumentos, usa o singleton do pacote e um runTool
 * criado sobre ele. O estado por ligação (autenticado? sessionId?)
 * vive num WeakMap, nunca em `let` solto.
 */
export function createRouterLink({ registry = routerRegistry, runTool = null } = {}) {
  const effectiveRunTool = runTool ?? createToolRunner({ registry });
  const states = new WeakMap(); // ws -> { sessionId, authed }

  return async function router_link_impl(ws, context, msg) {
    const parsed = parseMsg(msg);
    if (!parsed) return; // abertura de ligação / frame vazio / inválido: ignorar
    if (parsed.channel && parsed.channel !== STREAM_CHANNEL) return;
    if (parsed.type === 'ping') {
      send(ws, { type: 'pong' });
      return;
    }
    if (parsed.type === 'close') {
      const st = states.get(ws);
      if (st?.sessionId) registry.remove(st.sessionId);
      states.delete(ws);
      return;
    }

    let state = states.get(ws);
    if (!state) {
      state = { sessionId: null, authed: false };
      states.set(ws, state);
    }

    // ── 1º frame: autenticação por código de pareamento ──
    if (!state.authed) {
      if (parsed.type !== 'auth') {
        send(ws, { type: 'error', error: 'Não autenticado: envia primeiro { type: "auth", code }.' });
        return;
      }
      const code = parsed.code ?? parsed.pairingCode;
      if (!code) {
        send(ws, { type: 'error', error: 'Código de pareamento em falta.' });
        return;
      }
      const userId = context?.userId ?? context?.user?.id ?? null;
      const res = registry.consumePairingCode(code, userId);
      if (!res.ok) {
        send(ws, { type: 'error', error: res.reason });
        return;
      }
      // A sessão do hub (query ?session= da URL /ws) vira o sessionId
      // do registo; sem ela, gera-se um ext-<...>.
      const sessionId =
        (context && typeof context === 'object' && typeof context.sessionId === 'string' && context.sessionId) ||
        newSessionId();
      try {
        registry.add(sessionId, { send: (text) => ws.send(text) }, { userId: res.userId });
      } catch (err) {
        send(ws, { type: 'error', error: String((err && err.message) || err) });
        return;
      }
      state.sessionId = sessionId;
      state.authed = true;
      send(ws, { type: 'session', sessionId });
      return;
    }

    // ── Ligação autenticada ──
    // Resposta da extensão a um RPC iniciado pelo servidor (ex.: o
    // runTool pediu page.read): sem method, só id + result/error.
    if (parsed.jsonrpc === '2.0' && !parsed.method && parsed.id != null
      && (parsed.result !== undefined || parsed.error !== undefined)) {
      registry.handleMessage(state.sessionId, JSON.stringify(parsed));
      return;
    }
    // Pedido iniciado pela extensão a uma tool browser.* (sem RPC
    // pendente): corre no kernel e a resposta volta pelo mesmo socket.
    if (parsed.jsonrpc === '2.0' && typeof parsed.method === 'string'
      && parsed.method.startsWith('browser.')) {
      const args = { ...(parsed.params ?? {}), sessionId: state.sessionId };
      try {
        const result = await effectiveRunTool(parsed.method, args, { sessionId: state.sessionId });
        send(ws, { jsonrpc: '2.0', id: parsed.id, result });
      } catch (err) {
        send(ws, {
          jsonrpc: '2.0',
          id: parsed.id,
          error: { code: -32000, message: String((err && err.message) || err) },
        });
      }
      return;
    }
    // Qualquer outro frame JSON-RPC: entregar ao registo (ignora se
    // não houver RPC pendente, nunca rebenta a ligação).
    if (parsed.jsonrpc === '2.0') {
      registry.handleMessage(state.sessionId, JSON.stringify(parsed));
    }
  };
}

const defaultRouterLink = createRouterLink({ registry: routerRegistry });

// Sem a tag JSDoc de registo da rota aqui de propósito: o registo vive
// só em routes.js na raiz do pacote. Se esta função também tivesse a tag,
// o kernel montaria o canal duas vezes e cada frame seria tratado em
// duplicado (respostas JSON-RPC e runTool a correr 2x).
export async function router_link(ws, context, msg) {
  const norm = normalizeArgs(ws, context, msg);
  // Se a instância do pacote ligou as suas deps, o handler dela é
  // usado; senão usa-se o handler do registry singleton acima.
  return (boundRouterLink ?? defaultRouterLink)(norm.ws, norm.context, norm.msg);
}
