// packages/browser-extension/src/transport.js
// Transporte + registo de extensões ligadas.
//
// Desenho (@stream, sem mudança no kernel): a extensão abre UMA ligação
// persistente ao hub WebSocket já existente do Runtime, em /ws, canal
// 'browser-extension:link' (ver src/routes.js, router_link). O kernel
// descobre a rota pelo JSDoc @register_router / @stream e despacha cada
// frame para router_link(ws, context, msg). O kernel nunca empurra nada
// para o Chrome sem essa ligação: cada tool browser.* é um pedido
// JSON-RPC 2.0 enviado pela ligação da extensão pareada, com timeout
// de 30 s, e a resposta volta pela mesma ligação (handleMessage).
//
// Sem dependências: não há servidor WebSocket aqui. Não existe
// attachTransport nem endpoint /extension — o hub /ws já existe no
// kernel (Lógos, WsHub) e um segundo WebSocketServer na mesma porta
// entraria em conflito com ele. O registo, o pareamento e o
// encaminhamento são puros e testáveis sem rede.

import { randomInt } from 'node:crypto';

export const STREAM_CHANNEL = 'browser-extension:link';
export const PAIRING_CODE_TTL_MS = 10 * 60 * 1000; // 10 minutos
export const DEFAULT_RPC_TIMEOUT_MS = 30_000;

export function generatePairingCode() {
  // 6 dígitos, sem zero à esquerda (100000–999999).
  return String(randomInt(100_000, 1_000_000));
}

/**
 * Uma extensão ligada. `connection` é qualquer objeto com:
 *   send(text: string): void        — envia um frame para a extensão
 *   onMessage?(fn): void            — (opcional) regista o handler de resposta
 *   close?(): void
 * O registo não sabe se por baixo está um WebSocket real, um mock de
 * teste ou o transporte do kernel — só precisa de `send`.
 */
export class ExtensionRegistry {
  constructor({ now = () => Date.now(), onEvent = () => {} } = {}) {
    this.now = now;
    this.onEvent = onEvent; // (eventName, payload) — o kernel emite browser:extension.*
    this.connections = new Map(); // sessionId -> entry
    this.pending = new Map(); // rpcId -> { resolve, reject, timer }
    this.pairingCodes = new Map(); // code -> { userId, expiresAt }
    this.nextRpcId = 1;
  }

  // ── Pareamento ──────────────────────────────────────────────
  // 1. A extensão pede um código (ou o painel mostra um).
  // 2. O utilizador confirma o código no painel "Extensões conectadas"
  //    (panel-api.approveExtension) — é esse gesto humano que cria a
  //    confiança, não o código sozinho.
  // 3. A extensão liga-se com o código e ganha um sessionId.

  createPairingCode(userId) {
    const code = generatePairingCode();
    this.pairingCodes.set(code, { userId, expiresAt: this.now() + PAIRING_CODE_TTL_MS });
    return code;
  }

  consumePairingCode(code, userId) {
    const entry = this.pairingCodes.get(String(code));
    if (!entry) return { ok: false, reason: 'Código desconhecido.' };
    this.pairingCodes.delete(String(code));
    if (entry.expiresAt < this.now()) return { ok: false, reason: 'Código expirado.' };
    if (userId && entry.userId !== userId) return { ok: false, reason: 'Código de outro utilizador.' };
    return { ok: true, userId: entry.userId };
  }

  // ── Registo ─────────────────────────────────────────────────
  add(sessionId, connection, { userId = null, userAgent = null, tabUrl = null } = {}) {
    if (!sessionId || typeof sessionId !== 'string') {
      throw new Error('sessionId é obrigatório para registar uma extensão.');
    }
    if (!connection || typeof connection.send !== 'function') {
      throw new Error('connection.send(text) é obrigatório.');
    }
    const entry = {
      sessionId,
      connection,
      userId,
      userAgent,
      tabUrl,
      status: 'connected',
      connectedAt: this.now(),
      lastSeen: this.now(),
    };
    this.connections.set(sessionId, entry);
    this.onEvent('browser:extension.connected', { sessionId, userId });
    return entry;
  }

  remove(sessionId) {
    const entry = this.connections.get(sessionId);
    if (!entry) return false;
    // Falhar os RPC pendentes em vez de os deixar pendurados até ao timeout.
    for (const [id, p] of this.pending) {
      if (p.sessionId === sessionId) {
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new Error('Extensão desligou-se durante a chamada.'));
      }
    }
    this.connections.delete(sessionId);
    this.onEvent('browser:extension.disconnected', { sessionId, userId: entry.userId });
    return true;
  }

  get(sessionId) {
    return this.connections.get(sessionId) ?? null;
  }

  list() {
    return [...this.connections.values()].map((e) => ({
      sessionId: e.sessionId,
      userId: e.userId,
      userAgent: e.userAgent,
      tabUrl: e.tabUrl,
      status: e.status,
      connectedAt: e.connectedAt,
      lastSeen: e.lastSeen,
    }));
  }

  isConnected(sessionId) {
    return this.connections.has(sessionId);
  }

  // ── Encaminhamento JSON-RPC ─────────────────────────────────
  // Devolve uma Promise com o `result` da extensão. Rejeita em timeout
  // ou se a extensão responder com `error`. O `method` é o nome interno
  // da extensão (ex.: 'page.read'), não o nome da tool do kernel.

  call(sessionId, method, params = {}, timeoutMs = DEFAULT_RPC_TIMEOUT_MS) {
    const entry = this.connections.get(sessionId);
    if (!entry) {
      return Promise.reject(new Error(`Nenhuma extensão ligada com sessão ${sessionId}.`));
    }
    const id = this.nextRpcId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Tempo limite (${timeoutMs / 1000}s) à espera da extensão.`));
      }, timeoutMs);
      // O timer NÃO pode ter unref(): ele é o único trabalho pendente
      // no teste de timeout; com unref() o node:test vê o event loop
      // vazio e cancela o teste antes dos 50 ms.
      this.pending.set(id, { sessionId, resolve, reject, timer });
      try {
        entry.connection.send(payload);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
      entry.lastSeen = this.now();
    });
  }

  /** Chamado quando chega um frame da extensão (resposta a um RPC). */
  handleMessage(sessionId, text) {
    let msg;
    try {
      msg = JSON.parse(String(text));
    } catch {
      return; // Frame inválido: ignorar, nunca rebentar a ligação.
    }
    const entry = this.connections.get(sessionId);
    if (entry) entry.lastSeen = this.now();
    if (msg.id == null || !this.pending.has(msg.id)) return; // notificação, não resposta
    const { resolve, reject, timer } = this.pending.get(msg.id);
    clearTimeout(timer);
    this.pending.delete(msg.id);
    if (msg.error) reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
    else resolve(msg.result);
  }
}

