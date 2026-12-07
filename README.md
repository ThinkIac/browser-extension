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
Chrome (extensão) ── WebSocket /ws, canal browser-extension:link ──► Runtime (este pacote)
   side panel / content script                 ExtensionRegistry
                                               ├─ browser.* tools
                                               ├─ governança (sessão dedicada)
                                               └─ panel-api (painel do workspace)
Agente ── tools/call browser.navigate ──► registry.call(sessionId, 'page.navigate')
```

A extensão abre **uma ligação persistente** ao hub WebSocket que já
existe no kernel (`/ws`, WsHub) e fica à escuta no canal
`browser-extension:link`. Cada tool é um pedido JSON-RPC 2.0 por essa
ligação, com timeout de 30 s. Sem ligação, a tool responde "nenhuma
extensão ligada". O MCP Streamable HTTP (`/mcp`) continua a existir,
mas é requisição e resposta — não serve para o servidor empurrar
chamadas para o Chrome, por isso o transporte persistente é obrigatório.

Não há endpoint `/extension` nem `attachTransport`: o kernel descobre
a rota `router_link` em `src/routes.js` pelo JSDoc `@register_router
link` / `@stream` / `@direction bidirectional` / `@channel
browser-extension:link` e liga-a ao hub `/ws`. O `onBoot` do pacote
não recebe (nem precisa de) nenhum servidor WebSocket, e não existe
nenhuma função `authenticate()` do host para passar — a autenticação
é o código de pareamento de 6 dígitos no primeiro frame, como
terminal/hermes.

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
   pacotes). No cloud atual, o caminho é instalar via MCP: `write_file`
   dos ficheiros para `packages/browser-extension/` e depois
   `runtime_commit` do pacote.
2. Reiniciar o Runtime (a rota `@stream` é descoberta no arranque).
   No log deve aparecer `browser-extension registered [WS:bidirectional]
   /browser-extension/link`.
3. Ligar a extensão no Chrome: ela abre
   `wss://thinkiac.cloud/ws?session=ext-<id>` (id estável gerado uma
   vez e guardado no Chrome) e autentica-se com o código de pareamento
   no primeiro frame.

## Fluxo de pareamento (o painel gera, o utilizador digita na extensão)

1. O utilizador abre o painel **Extensões conectadas** do workspace e
   clica em gerar código: `panelApi.createPairingCode()` (rota `POST
   /browser-extension/pairing-code`) devolve `{ code, expiresAt }` —
   um código de 6 dígitos, uso único, válido por 10 minutos.
2. O painel mostra o código ao utilizador. O utilizador digita-o no
   campo "Código de pareamento" do side panel da extensão e clica em
   "Guardar código".
3. A extensão liga-se com esse código no primeiro frame `auth` e ganha
   um `sessionId` de ligação. A rota `@stream` consome o código
   (`registry.consumePairingCode`): um segundo uso do mesmo código
   falha, e um código expirado falha.
4. Revogar no painel desliga a extensão na hora; para voltar, tem de
   parear de novo (gerar outro código no painel).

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

- `createPairingCode(userId?)` — gera o código de 6 dígitos que o
  painel mostra ao utilizador; devolve `{ code, expiresAt }`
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
API do painel, rota `@stream` (`src/routes.js`, canal
`browser-extension:link` no hub `/ws`), 22 testes `node:test`.

**Stub / por fazer (TODO marcado no código):**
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

22 testes, sem rede e sem Runtime: registo, pareamento (incluindo o
código gerado pelo painel: 6 dígitos, uso único, expiração, utilizador
errado), validação de schema, encaminhamento, governança, timeout,
registo das tools no `onBoot`, contrato do pacote e rota @stream (auth,
ping/pong, respostas JSON-RPC).
