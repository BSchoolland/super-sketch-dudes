import type express from "express";

// Pages loaded before forge became generator call /api/map-forge, read a player's standing as `forge` and a map
// being made as "forging". Drop this, with the /forged static alias in index.ts, a week after that deploy.
const OLD_MAP_ROUTES = /^(.*?\/api)\/map-forge(?=[/?]|$)/;

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const oldMap = (m: unknown): unknown => (isObject(m) && m.status === "making" ? { ...m, status: "forging" } : m);

function oldShape(body: unknown, mapRoute: boolean): unknown {
  if (!isObject(body)) return body;
  if (mapRoute) return Array.isArray(body.maps) ? { ...body, maps: body.maps.map(oldMap) } : oldMap(body);
  return "standing" in body ? { ...body, forge: body.standing } : body;
}

/** Before anything reads the path: answers an old page in the shapes it reads. */
export const legacyPageCalls: express.RequestHandler = (req, res, next) => {
  const mapRoute = OLD_MAP_ROUTES.test(req.url);
  if (mapRoute) req.url = req.url.replace(OLD_MAP_ROUTES, "$1/maps");
  if (mapRoute || /\/api\/(library|characters)\b/.test(req.url)) {
    const json = res.json.bind(res);
    res.json = (body: unknown) => json(oldShape(body, mapRoute));
  }
  next();
};
