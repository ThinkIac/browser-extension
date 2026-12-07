// packages/browser-extension/src/panel-api.js
// API do painel "Extensões conectadas" no workspace (shell).
//
// O painel NÃO conversa no chat: ele gere e governa. O chat vive no
// side panel da extensão. Isto aqui é a superfície que a UI do shell
// chama (rotas HTTP do pacote, a ligar ao router do kernel no onBoot):
//   GET    /browser-extension/extensions        → listExtensions()
//   POST   /browser-extension/pairing-code      → createPairingCode()
//   POST   /browser-extension/extensions/approve → approveExtension()
//   POST   /browser-extension/extensions/revoke  → revokeExtension()
//   GET    /browser-extension/extensions/:id/log → extensionActivityLog()
//
// Pareamento (decisão do João): o PAINEL gera o código e o utilizador
// digita-o na extensão. O painel chama createPairingCode() e mostra o
// código de 6 dígitos ao utilizador; a extensão envia-o no primeiro
// frame auth e a rota @stream consome-o (uso único, TTL 10 min).
// A extensão nunca gera o seu próprio código.
//
// O log de atividade é em memória nesta versão (cap 200 entradas);
// a versão persistente deve usar o store do pacote (Scriba), como
// calendar e tasks fazem — ver TODO em createPanelApi.

import { DEDICATED_SESSION_ID } from './governance.js';
import { PAIRING_CODE_TTL_MS } from './transport.js';

export const ACTIVITY_LOG_CAP = 200;

export function createActivityLog() {
  const entries = [];
  return {
    push(entry) {
      entries.push({ at: new Date().toISOString(), ...entry });
      if (entries.length > ACTIVITY_LOG_CAP) entries.splice(0, entries.length - ACTIVITY_LOG_CAP);
    },
    list(sessionId = null, limit = 50) {
      const all = sessionId ? entries.filter((e) => e.sessionId === sessionId) : entries;
      return all.slice(-limit);
    },
    get size() {
      return entries.length;
    },
  };
}

export function createPanelApi({ registry, activityLog, onEvent = () => {}, now = () => Date.now() } = {}) {
  if (!registry) throw new Error('createPanelApi precisa de um ExtensionRegistry.');
  const log = activityLog ?? createActivityLog();
  // Estado de aprovação por sessão: 'pending' | 'approved' | 'revoked'.
  // TODO(persistência): guardar em Scriba (tabela browser_extension) para
  // sobreviver ao restart; hoje vive só em memória.
  const approvals = new Map();

  return {
    /**
     * Gera um código de pareamento de 6 dígitos para o painel mostrar
     * ao utilizador. O utilizador digita-o na extensão; o primeiro
     * frame auth da extensão consome-o (uso único, TTL 10 min).
     * O código em si nunca vai para o log de atividade.
     * Devolve { code, expiresAt } (expiresAt em ms, epoch).
     */
    createPairingCode(userId = null) {
      const code = registry.createPairingCode(userId);
      const expiresAt = now() + PAIRING_CODE_TTL_MS;
      log.push({ tool: 'extension.pairing_code_created', ok: true });
      onEvent('browser:extension.pairing_code_created', { expiresAt });
      return { code, expiresAt };
    },

    /** Lista extensões ligadas + estado de aprovação de cada uma. */
    listExtensions() {
      return registry.list().map((e) => ({
        ...e,
        dedicatedSession: DEDICATED_SESSION_ID,
        approval: approvals.get(e.sessionId) ?? 'pending',
      }));
    },

    /**
     * Aprova uma extensão pareada. `policy` é a política da sessão
     * dedicada: { mode: 'auto' } liberta escritas (exceto BLOCKED),
     * qualquer outro modo mantém a aprovação por ação.
     * Só código humano (o painel) chama isto — nunca uma tool do agente.
     */
    approveExtension(sessionId, { policy = { mode: 'semi' }, approvedBy = null } = {}) {
      if (!registry.isConnected(sessionId)) {
        throw new Error(`Nenhuma extensão ligada com sessão ${sessionId}.`);
      }
      approvals.set(sessionId, 'approved');
      const entry = registry.get(sessionId);
      if (entry) entry.policy = policy;
      log.push({ tool: 'extension.approved', sessionId, ok: true, approvedBy });
      onEvent('browser:extension.approved', { sessionId, policy });
      return { sessionId, approval: 'approved', policy };
    },

    /** Revoga e desliga: a extensão tem de parear de novo para voltar. */
    revokeExtension(sessionId, { revokedBy = null } = {}) {
      approvals.set(sessionId, 'revoked');
      log.push({ tool: 'extension.revoked', sessionId, ok: true, revokedBy });
      onEvent('browser:extension.revoked', { sessionId });
      registry.remove(sessionId);
      return { sessionId, approval: 'revoked' };
    },

    /** Últimas ações dessa extensão (ou de todas, sem sessionId). */
    extensionActivityLog(sessionId = null, limit = 50) {
      return log.list(sessionId, limit);
    },
  };
}
