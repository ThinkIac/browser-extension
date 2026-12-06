# @thinkiac/browser-extension — pacote servidor (ThinkIac/browser-extension)

Ponte entre o kernel ThinkIac e a extensão **ThinkIac for Chrome**.
É o lado do servidor: regista as tools `browser.*` no kernel e encaminha
cada chamada para a extensão Chrome pareada, que é quem realmente mexe
no navegador do utilizador.

> **Dois repositórios, dois papéis — não misturar:**
>
> | Repo | Papel | Código |
> |---|---|---|
> | `ThinkIac/chrome-extension` | Cliente no Chrome (MV3: side panel, content script, service worker) | Chama o Runtime, lê a página |
> | `ThinkIac/browser-extension` (**este**) | Pacote do Runtime | Expõe `browser.*` aos agentes, gere ligações e governança |
>
> A extensão sozinha só sabe *pedir* coisas ao Runtime (Fase 1, Cloud
> direto). Com este pacote, o sentido inverte-se: o **agente passa a
> poder usar o Chrome como ferramenta** — navegar, ler, clicar, preencher.

## Arquitetura

```
Chrome (extensão) ── WebSocket /extension ──► Runtime (este pacote)
   side panel / content script                 ExtensionRegistry
                                               ├─ browser.* tools
                                               ├─ governança (sessão dedicada)
                                               └─ panel-api (painel do workspace)
Agente ── tools/call browser.navigate ──► registry.call(sessionId, 'page.navigate')
```

A extensão abre **uma ligação persistente** (`/extension`) e fica à
escuta. Cada tool é um pedido JSON-RPC 2.0 por essa ligação, com
timeout de 30 s. Sem ligação, a tool responde "nenhuma extensão ligada".
O MCP Streamable HTTP (`/mcp`) continua a existir, mas é requisição e
resposta — não serve para o servidor empurrar chamadas para o Chrome,
por isso o transporte persistente é obrigatório.

## Tools expostas

| Tool | Tipo | Método na extensão | Nota |
|---|---|---|---|
| `browser.navigate` | escrita | `page.navigate` | URL tem de ser http(s) |
| `browser.read_page` | leitura | `page.read` | título, URL, texto, links |
| `browser.click` | escrita | `page.click` | seletor CSS ou texto |
| `browser.type` | escrita | `page.type` | **nunca** em campo de senha |
| `browser.screenshot` | leitura | `page.screenshot` | PNG como data URL |
| `browser.list_extensions` | leitura | — | lista as ligadas |

## Instalação como pacote ThinkIac

Segue a convenção dos pacotes `calendar` e `tasks`: ESM, sem
dependências externas, `package.json` com `manifest` e `runtime.provides`.

1. Copiar esta pasta para `packages/browser-extension/` no monorepo
   (ou adicioná-la ao perfil em `profiles/default.json`, como os outros
   pacotes).
2. No `onBoot` do pacote, passar o servidor WebSocket do Runtime e o
   `authenticate()` do host — ver TODO em `src/transport.js`
   (`attachTransport`). Sem isso, o registo funciona mas nenhuma
   extensão real se liga.
3. Reiniciar o Runtime (o `onBoot` só corre no arranque).

## Fluxo de pareamento

1. A extensão pede um código de 6 dígitos (ou o painel mostra um).
2. O utilizador confirma o código no painel **Extensões conectadas**
   do workspace (`panel-api.approveExtension`) — é esse gesto humano
   que cria a confiança.
3. A extensão liga-se com o código e ganha um `sessionId` de ligação.
4. O código expira em 10 minutos e só pode ser usado uma vez.
5. Revogar no painel desliga a extensão na hora; para voltar, tem de
   parear de novo.

## Modelo de segurança

- **Sessão dedicada `chrome-extension`**: a extensão corre sempre
  nela, nunca na sessão do utilizador nem sem sessão. Sem `sessionId`
  rastreável, a escrita é vetada (`MISSING_SESSION`), igual ao
  video-board.
- **Leitura livre, escrita com aprovação**: por omissão a escrita pede
  confirmação; a política `auto` da sessão liberta-a, mas a lista
  BLOCKED continua a vetar.
- **BLOCKED** (nem `auto` aprova): preencher senhas/segredos, publicar
  ou confirmar pagamento/compra, navegar para `chrome://` ou
  `javascript:`.
- **Identidade do transporte, nunca dos args**: o `sessionId` dos
  argumentos só escolhe *qual* extensão pareada usar; quem prova quem
  é quem é a ligação WebSocket autenticada.
- **Senhas nunca saem do Chrome**: o content script remove campos de
  senha antes de extrair a página; o pacote veta `browser.type` neles.
- **Rasto**: todas as chamadas ficam no log de atividade do painel
  (em memória nesta versão, cap de 200 — ver abaixo).

## Painel do workspace

A API em `src/panel-api.js` serve o painel **Extensões conectadas**:

- `listExtensions()` — ligadas + estado de aprovação
- `approveExtension(sessionId, { policy })` — aprova e define a política
- `revokeExtension(sessionId)` — revoga e desliga
- `extensionActivityLog(sessionId?, limit)` — últimas ações

O chat continua no side panel da extensão; este painel é só gestão
e governança. As rotas HTTP estão declaradas em `src/index.js`
(`routes`) para ligar ao router do kernel.

## O que está feito vs. o que é stub

**Feito e testado:** registo de extensões, pareamento (código 6 dígitos,
uso único, expiração), encaminhamento JSON-RPC com timeout de 30 s,
validação de schema das 6 tools, governança (leitura/escrita/BLOCKED),
API do painel, 7 testes `node:test`.

**Stub / por fazer (TODO marcado no código):**
- `attachTransport` — ligar o servidor WebSocket real do Runtime e o
  `authenticate()` do host; hoje nenhum servidor é criado pelo pacote.
- Persistência do log de atividade e das aprovações em Scriba (hoje em
  memória; um restart perde-os).
- Rotas HTTP do painel ligadas ao router do kernel.
- A UI do painel no shell (views) — só a API existe.
- `browser.screenshot` e os métodos `page.*` do lado da extensão
  (repo `ThinkIac/chrome-extension`, V1).
- O nome exato da tool de chat no Runtime (`agent.call_llm` no cliente
  da extensão — confirmar antes do primeiro teste real).

## Testes

```bash
node --test test/
npm test
```

7 testes, sem rede e sem Runtime: registo, pareamento, validação de
schema, encaminhamento, governança, timeout e registo das tools no
`onBoot`.
