// packages/browser-extension/src/governance.js
// Política de governança da ponte com a extensão.
//
// Regras (iguais às do video-board, que já provou o modelo em produção):
//  - A extensão corre numa sessão dedicada 'chrome-extension', nunca na
//    sessão do utilizador nem sem sessão. Sem sessionId rastreável, a
//    escrita é vetada (o veto MISSING_SESSION do cognitive-governance).
//  - Leitura (read_page, list_extensions, screenshot) é livre.
//  - Escrita (navigate, click, type) exige aprovação, salvo se a política
//    da sessão for `auto` — e mesmo em `auto`, a lista BLOCKED continua
//    a vetar.
//  - A identidade nunca vem dos argumentos da tool: o sessionId é o do
//    transporte (o WebSocket pareado), nunca de `args.sessionId` escrito
//    pelo modelo. Os args só escolhem QUAL extensão pareada usar, e o
//    transporte confirma que essa extensão pertence à sessão.

export const DEDICATED_SESSION_ID = 'chrome-extension';

export const READ_TOOLS = new Set([
  'browser.read_page',
  'browser.list_extensions',
  'browser.screenshot',
]);

export const WRITE_TOOLS = new Set([
  'browser.navigate',
  'browser.click',
  'browser.type',
]);

// Ações que nem a política `auto` aprova. Espelha o BLOCKED do engine
// de governança: segredos, bypass de segurança e publicação.
export const BLOCKED = [
  {
    id: 'passwords',
    match: (tool, args) =>
      tool === 'browser.type' &&
      /pass(word|wd)|senha|secret|token|api[-_ ]?key/i.test(
        String(args?.field ?? '') + ' ' + String(args?.label ?? ''),
      ),
    reason: 'Nunca preencher campos de senha/segredo via agente.',
  },
  {
    id: 'publish',
    match: (tool, args) =>
      tool === 'browser.click' &&
      /publicar|publish|postar|enviar pagamento|confirmar compra|checkout/i.test(
        String(args?.label ?? '') + ' ' + String(args?.text ?? ''),
      ),
    reason: 'Publicar, postar ou confirmar pagamento exige aprovação humana explícita.',
  },
  {
    id: 'bypass',
    match: (tool, args) =>
      tool === 'browser.navigate' &&
      /chrome:\/\/|about:config|javascript:/i.test(String(args?.url ?? '')),
    reason: 'Navegar para URLs internas do navegador ou javascript: é bypass.',
  },
];

/**
 * Decide se uma chamada pode avançar.
 * @param {string} tool - nome da tool browser.*
 * @param {object} args - argumentos validados
 * @param {{ mode?: 'auto'|'semi'|'manual' }} [sessionPolicy]
 * @returns {{ allowed: boolean, requiresApproval: boolean, reason?: string }}
 */
export function checkPolicy(tool, args = {}, sessionPolicy = {}) {
  for (const rule of BLOCKED) {
    if (rule.match(tool, args)) {
      return { allowed: false, requiresApproval: false, reason: `BLOCKED:${rule.id} — ${rule.reason}` };
    }
  }
  if (READ_TOOLS.has(tool)) {
    return { allowed: true, requiresApproval: false };
  }
  if (WRITE_TOOLS.has(tool)) {
    if (sessionPolicy.mode === 'auto') {
      return { allowed: true, requiresApproval: false };
    }
    // Por omissão (semi/manual): escrita pede confirmação.
    return { allowed: true, requiresApproval: true, reason: 'Escrita no navegador exige aprovação.' };
  }
  return { allowed: false, requiresApproval: false, reason: `Tool desconhecida: ${tool}` };
}
