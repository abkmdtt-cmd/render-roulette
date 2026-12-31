// API client for the standalone server: POST /api/<action> with the
// args as JSON, returning the game envelope. Types mirror
// server/src/game.ts (type-only import, no server code in bundle).

import type { Envelope } from "../../server/src/game";

export type { Envelope };

async function call(action: string, args: Record<string, unknown>): Promise<Envelope> {
  const res = await fetch(`/api/${action}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  return (await res.json()) as Envelope;
}

export const api = {
  createRoom: (args: { name: string }) => call("createroom", args),
  joinRoom: (args: { code: string; name: string }) => call("joinroom", args),
  getState: (args: { code: string; token: string }) => call("getstate", args),
  playCard: (args: { code: string; token: string; card: string; cupId?: number }) =>
    call("playcard", args),
  drink: (args: { code: string; token: string; cupId: number; drinker: "self" | "opponent" }) =>
    call("drink", args),
  advance: (args: { code: string; token: string; expectedVersion: number }) =>
    call("advance", args),
  rematch: (args: { code: string; token: string }) => call("rematch", args),
  leaveRoom: (args: { code: string; token: string }) => call("leaveroom", args),
};
