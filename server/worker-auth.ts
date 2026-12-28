import type express from "express";

/**
 * What the generator worker, the tools and BenBot's jobs call with: GENERATOR_TOKEN in the x-generator-token header,
 * the worker under /api/worker/.
 */
export const TOKEN_HEADER = "x-generator-token";

/** Whether the request carries the token: in the header or, where `query` allows it, as ?token=. */
export function hasToken(req: express.Request, token: string, query = false): boolean {
  const sent = req.get(TOKEN_HEADER) ?? (query ? String(req.query.token ?? "") : "");
  return !!token && sent === token;
}

/** Answers 401 unless the request carries the token. */
export function requireToken(req: express.Request, res: express.Response, token: string, query = false): boolean {
  if (hasToken(req, token, query)) return true;
  res.status(401).json({ error: "bad token" });
  return false;
}
