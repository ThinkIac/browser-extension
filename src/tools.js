// packages/browser-extension/src/tools.js
// Definições das tools browser.* expostas ao kernel / MCP.
//
// Cada tool:
//  1. valida os args contra o inputSchema (sem inventar valores);
//  2. exige uma extensão ligada (sessionId de uma ligação real);
//  3. passa pela governança (governance.js — escrita pede aprovação
//     salvo política `auto`, BLOCKED veta sempre);
//  4. encaminha por JSON-RPC para a extensão e devolve o `result`.
//
// O nome da tool do kernel (browser.navigate) é diferente do método
// interno da extensão (page.navigate): o mapa está em METHOD_MAP.

import { checkPolicy, DEDICATED_SESSION_ID } from './governance.js';

export const TOOL_DEFS = [
  {
    name: 'browser.navigate',
    description: 'Navega a aba da extensão para uma URL. Escrita: exige aprovação salvo política auto.',
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'url'],
      properties: {
        sessionId: { type: 'string', description: 'Sessão da extensão ligada.' },
        url: { type: 'string', description: 'URL http(s) de destino.' },
      },
    },
  },
  {
    name: 'browser.read_page',
    description: 'Lê a página atual da extensão: título, URL, texto visível, títulos e links.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string' },
        maxChars: { type: 'number', description: 'Máximo de caracteres de texto (por omissão 12000).' },
      },
    },
  },
  {
    name: 'browser.click',
    description: 'Clica num elemento da página, por seletor CSS ou texto visível. Escrita.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: {
        sessionId: { type: 'string' },
        selector: { type: 'string', description: 'Seletor CSS do elemento.' },
        text: { type: 'string', description: 'Texto visível do elemento (alternativa ao seletor).' },
        label: { type: 'string', description: 'Rótulo usado pela governança (ex.: texto do botão).' },
      },
    },
  },
  {
    name: 'browser.type',
    description: 'Escreve texto num campo da página. Escrita. Nunca usar em campos de senha.',
    inputSchema: {
      type: 'object',
      required: ['sessionId', 'selector', 'text'],
      properties: {
        sessionId: { type: 'string' },
        selector: { type: 'string', description: 'Seletor CSS do campo.' },
        text: { type: 'string', description: 'Texto a escrever.' },
        field: { type: 'string', description: 'Nome/tipo do campo, para a regra BLOCKED.' },
        label: { type: 'string' },
      },
    },
  },
  {
    name: 'browser.screenshot',
    description: 'Captura a área visível da aba como imagem (data URL PNG). Leitura.',
    inputSchema: {
      type: 'object',
      required: ['sessionId'],
      properties: { sessionId: { type: 'string' } },
    },
  },
  {
    name: 'browser.list_extensions',
    description: 'Lista as extensões Chrome ligadas a este Runtime (sessão, utilizador, aba atual).',
    inputSchema: { type: 'object', required: [], properties: {} },
  },
];

// Método interno da extensão para cada tool do kernel.
const METHOD_MAP = {
  'browser.navigate': 'page.navigate',
  'browser.read_page': 'page.read',
  'browser.click': 'page.click',
  'browser.type': 'page.type',
  'browser.screenshot': 'page.screenshot',
};

export function getToolDef(name) {
  return TOOL_DEFS.find((t) => t.name === name) ?? null;
}

export function validateArgs(def, args = {}) {
  const errors = [];
  for (const key of def.inputSchema.required ?? []) {
    if (args[key] === undefined || args[key] === null || args[key] === '') {
      errors.push(`"${key}" é obrigatório.`);
    }
  }
  for (const [key, value] of Object.entries(args)) {
    const prop = def.inputSchema.properties?.[key];
    if (!prop) continue; // chaves extra são ignoradas, não são erro
    if (prop.type === 'string' && typeof value !== 'string') errors.push(`"${key}" tem de ser texto.`);
    if (prop.type === 'number' && typeof value !== 'number') errors.push(`"${key}" tem de ser número.`);
  }
  if (def.name === 'browser.navigate' && args.url && !/^https?:\/\//i.test(args.url)) {
    errors.push('"url" tem de começar por http:// ou https://.');
  }
  if (def.name === 'browser.click' && !args.selector && !args.text) {
    errors.push('browser.click precisa de "selector" ou "text".');
  }
  return errors;
}

export function createToolRunner({ registry, activityLog = null, timeoutMs = 30_000 } = {}) {
  if (!registry) throw new Error('createToolRunner precisa de um ExtensionRegistry.');
  return async function runTool(name, args = {}, ctx = {}) {
    const def = getToolDef(name);
    if (!def) throw new Error(`Tool desconhecida: ${name}`);
    const errors = validateArgs(def, args);
    if (errors.length) throw new Error(`Argumentos inválidos em ${name}: ${errors.join(' ')}`);

    if (name === 'browser.list_extensions') {
      return { extensions: registry.list(), dedicatedSession: DEDICATED_SESSION_ID };
    }

    const { sessionId } = args;
    if (!registry.isConnected(sessionId)) {
      throw new Error(`Nenhuma extensão ligada com sessão ${sessionId}. Liga a extensão e volta a tentar.`);
    }

    // A sessão de governança é a da ligação (ctx.sessionId do transporte);
    // o sessionId dos args só escolhe a extensão. Se divergirem, o
    // transporte é a fonte de verdade — aqui regista-se o facto.
    const sessionPolicy = ctx.sessionPolicy ?? {};
    const policy = checkPolicy(name, args, sessionPolicy);
    if (!policy.allowed) throw new Error(policy.reason ?? `Ação vetada pela governança: ${name}`);
    if (policy.requiresApproval && !ctx.approved) {
      const err = new Error(policy.reason ?? 'Escrita no navegador exige aprovação.');
      err.code = 'APPROVAL_REQUIRED';
      err.tool = name;
      err.args = args;
      throw err;
    }

    const params = { ...args };
    delete params.sessionId;
    const result = await registry.call(sessionId, METHOD_MAP[name], params, ctx.timeoutMs ?? timeoutMs);
    activityLog?.push?.({ at: new Date().toISOString(), tool: name, sessionId, ok: true });
    return result;
  };
}
