// packages/browser-extension/routes.js
// Rota @stream nativa — o kernel descobre-a AQUI, na raiz do pacote
// (convenção hermes/terminal: routes.js na raiz, não em src/).
// A implementação vive em src/routes.js; esta função é só a porta de
// entrada que o hub /ws chama, com o JSDoc que o kernel lê.

import { router_link as routerLinkImpl } from './src/routes.js';

export async function router_link(ws, context, msg) {
  /**
   * @register_router link
   * @stream
   * @direction bidirectional
   * @channel browser-extension:link
   */
  return routerLinkImpl(ws, context, msg);
}

export default router_link;
