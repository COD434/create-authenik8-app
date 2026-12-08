import type { Server } from "node:http";
import type { Socket } from "node:net";

import type { RouteContext } from "./studio-types.js";

/**
 * Stop serving and exit, always after the response has been written. Used by
 * the explicit quit route and by the update apply route (ADR-0011): both
 * answer first, then tear down the runner and every connection so the next
 * step (a fresh Studio, or an installer replacing files) finds no locks.
 */
export function shutdownStudio(ctx: RouteContext): void {
  const socket = ctx.req.socket as Socket & { // canon-ignore A8-TS-06: single boundary cast for Node socket server; no double cast
    server?: Server & { closeAllConnections?: () => void; closeIdleConnections?: () => void };
  };
  const srv = socket.server;
  setTimeout(() => {
    ctx.runner.stop();
    srv?.closeAllConnections?.();
    srv?.closeIdleConnections?.();
    srv?.close(() => { if (!process.env.VITEST) process.exit(0); });
    setTimeout(() => { if (!process.env.VITEST) process.exit(0); }, 1500).unref();
  }, 100);
}
