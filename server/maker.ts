import type express from "express";
import type { MakerPage } from "../shared/account";
import { playerOf } from "./auth";
import { listedCharactersOf } from "./characters";
import { findCharacter, nameOf } from "./library";
import { listedMapsOf } from "./map-community";
import { mapJob } from "./map-jobs";

/**
 * A player's page: every character and map of theirs that COMMUNITY lists. It's asked for by one of those, never by
 * the player's id, which can be a Google account's number and stays on the server.
 */
export function attachMaker(api: express.Router): void {
  const owners = {
    character: (id: string) => findCharacter(id)?.owner,
    map: (id: string) => mapJob(id)?.owner,
  };
  for (const kind of ["character", "map"] as const) {
    api.get(`/maker/${kind}/:id`, (req, res) => {
      const owner = owners[kind](req.params.id), caller = playerOf(req)?.id ?? "";
      const characters = owner ? listedCharactersOf(owner, caller) : [], maps = owner ? listedMapsOf(owner, caller) : [];
      if (!owner || !(kind === "character" ? characters : maps).some((x) => x.id === req.params.id)) return res.status(404).json({ error: `no such public ${kind}` });
      res.json({ name: nameOf(owner) ?? "?", characters, maps } satisfies MakerPage);
    });
  }
}
