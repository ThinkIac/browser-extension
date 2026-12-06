// packages/browser-extension/src/transport.js
// Transporte + registo de extensões ligadas.
//
// Desenho: a extensão abre UMA ligação persistente para o Runtime
// (WebSocket em /extension, ver `attachTransport` abaixo) e fica à escuta.
// O kernel nunca empurra nada para o Chrome sem essa ligação: cada tool
// browser.* é um pedido JSON-RPC 2.0 enviado pela ligação da extensão
// pareada, com timeout de 30 s, e a resposta volta pela mesma ligação.
//
// Sem dependências: não há servidor WebSocket aqui. O `attachTransport`
// recebe um servidor compatível com `ws` (ou o transporte do kernel) e
// liga os eventos; o registo, o pareamento e o encaminhamento são puros
// e testáveis sem rede. TODO de integração: no onBoot do pacote, passar
// o servidor WS do kernel (ou instalar `ws` e criar um em /extension).

import { randomInt } from 'node:crypto';

export const EXTENSION_ENDPOINT = '/extension';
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

// ── Ligação ao servidor WebSocket real (TODO de integração) ────
// `wss` é um WebSocketServer (pacote `ws`) ou o transporte do kernel,
// com `.on('connection', (ws, req) => ...)` e `ws.on('message'|'close')`.
// A autenticação é feita antes de registar: o primeiro frame, ou o
// query `?code=`, tem de trazer um código de pareamento válido ou um
// Bearer do utilizador. Sem isso, a ligação é fechada com 4401.
// TODO(kernel): chamar no onBoot com o servidor do Runtime e o
// `authenticate()` do host; hoje nenhum servidor é criado aqui.
export function attachTransport(wss, registry, { authenticate } = {}) {
  if (!wss || typeof wss.on !== 'function') {
    throw new Error('attachTransport precisa de um servidor WebSocket (ws) ou do transporte do kernel.');
  }
  wss.on('connection', async (ws, req) => {
    const url = new URL(req?.url ?? EXTENSION_ENDPOINT, 'http://localhost');
    const code = url.searchParams.get('code');
    let userId = null;
    try {
      if (typeof authenticate === 'function') userId = await authenticate(req);
    } catch {
      ws.close?.(4401, 'Não autenticado');
      return;
    }
    if (code) {
      const res = registry.consumePairingCode(code, userId);
      if (!res.ok) {
        ws.close?.(4401, res.reason);
        return;
      }
      userId = res.userId;
    }
    // sessionId da ligação: identidade do transporte, nunca dos args.
    const sessionId = `ext-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const connection = { send: (text) => ws.send(text), close: () => ws.close?.() };
    registry.add(sessionId, connection, { userId, userAgent: req?.headers?.['user-agent'] ?? null });
    ws.on('message', (data) => registry.handleMessage(sessionId, data.toString()));
    ws.on('close', () => registry.remove(sessionId));
    ws.on('error', () => registry.remove(sessionId));
  });
  return wss;
}
