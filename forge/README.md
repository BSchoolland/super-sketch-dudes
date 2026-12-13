# The forge

Turns a player's drawing into a fighter. Runs on Ben's machine as a worker that polls the site;
the site never calls in. One job = one character = one Opus session with full tools.

```
forge/
  worker.ts        poll loop: claim job -> runForge -> post bundle (or failure). N jobs in parallel.
  forge.ts         runForge: a git worktree per job, `claude -p` (claude-opus-5-5) on PROMPT.md, reads back payload.json
  PROMPT.md        the agent's prompt
  cli.ts           runForge on one local drawing, no server
  tools/           what the agent runs: sheet.ts, check.ts, preview.ts, deploy.ts (and the second pass's, below)
  sheet.ts         gpt-image-2.5-sunburst images.edit from the drawing, SHEET-PROMPT.md with the nine cell poses
  img/normalize.py sheet -> nine keyed, scaled, aligned cells + cells.json content boxes
  img/tile.py      the drawing itself as a sheet (sheet.ts --from-drawing)
  checks.ts        headless gate: lint/build/validate, determinism resim, ladder vs the house roster, recovery, KO, travel
  travel.ts        the travel check: a move whose hook drives f.vx has to carry the fighter along the floor
  exemplar/        the example fighters (SWORD GUY, FIRE WIZARD) the agent reads before writing its own
```

## A job

1. **Claim** `GET /api/forge/jobs/next` (header `x-forge-token`). 204 = nothing to do; poll every 2s.
   Job: `{ id, fighterId, playerName, attempts, hint }`. Download `GET /api/forge/jobs/:id/drawing.png`.
2. **Worktree** at `../forge-worktrees/<jobId>` from HEAD, `node_modules` symlinked, the drawing copied to
   `forge/work/<fighterId>/`.
3. **Agent** gets PROMPT.md and does everything with `forge/tools`:
   - `sheet.ts <drawing> <cells>` draws the 3x3 sheet and cuts it into cells (`--mirror` flips a left-facing one)
   - reviews every cell against the drawing; a bad one is dropped (`drop-cell.ts`, which also keeps the sheet
     from uploading), or the sheet is redrawn with `--note "…"` or built from the drawing with `--from-drawing`
   - reads the exemplar and its cells, writes `<fighterId>.fighter.js`
   - `check.ts` runs the gate; `preview.ts` renders contact sheets of every move with the real renderer
   - `deploy.ts --name --tagline` re-runs the gate and writes `payload.json`, the only thing that leaves the worktree
4. **Complete** `POST /api/forge/jobs/:id/complete` with the payload: `{ name, tagline, description, source,
   sprite: { px, feetPx, heightPx, anims }, cells: { <cell>: base64 png }, sheet, report }`.
   The server rebuilds and validates the bundle before it serves it. No payload after FORGE_JOB_MINUTES (shared/config.ts, 25), or the agent
   stops without deploying → `POST /api/forge/jobs/:id/fail { error }`.

Progress strings (shown to players on the reveal screen) come from the agent's tool calls: "drawing the
animation", "writing the fighter", "balance testing", "final checks and upload".

## The second pass

As soon as a character is made, the site queues its second pass (`server/polish.ts`, `<data>/polish-jobs.json`): its own
sounds and a taunt, its gameplay untouched. The character plays meanwhile; its library entry carries `polishing`.

```
  polish-worker.ts   the loop: claim -> fetch the live bundle -> runPolish -> post the polished version (or failure). POLISH_CONCURRENCY (2) slots
  polish.ts          runPolish: a worktree, `claude -p` on POLISH-PROMPT.md, the gate again on what it left
  POLISH-RESUMED.md  the opening when it resumes the character's own first-pass session
  POLISH-FRESH.md    the opening when it can't: a fresh session briefed from the live bundle
  POLISH-PROMPT.md   the rest: sounds, the taunt, polish-deploy
  polish-gate.ts     plays exactly like the live fighter (defs, a frame-for-frame match and every move, the CPU study),
                     the taunt is a taunt, every declared sound is there and passes
  sound.ts           fetching, cutting, levelling and describing sounds
  tools/taunt.ts, tools/sound.ts, tools/polish-deploy.ts   what the agent runs
```

1. **Claim** `GET /api/forge/polish/next` (forge token): `{ id, fighterId, forgeJobId, attempts, bundleUrl, drawingUrl, name,
   tagline, description, hint }`, 204 while a character waits in line or the generator rests. The worker downloads the
   live bundle, its cells and the drawing (public /gen URLs) into `forge/runs/polish/<id>/live/`.
2. **Mode.** Resumed when this machine still has the first pass: `forge/runs/<forgeJobId>/report.json` names its session and
   `~/.claude/projects/<the worktree path, dashed>/<session>.jsonl` exists with that cwd; the worktree is recreated at the same
   path (`../forge-worktrees/<forgeJobId>`) and the session continues as a fork (`--resume … --fork-session`). Claude Code
   purges sessions after about a month, so a backfill mostly runs fresh: a new session told the name, tagline, description,
   the player's words and where the fighter, cells and drawing are. The worker logs which, and why. `POLISH_MODE=fresh` on
   the worker never resumes (a resumed session re-reads the whole first pass each turn: $5.80 against $0.81 fresh in the
   first test).
3. **Agent.** The work folder has the live fighter, its cells (with a cells.json rebuilt for them), the drawing and
   `base/bundle.json`. It draws the taunt with `taunt.ts` (the sheets' image backend, `FORGE_SHEET_BACKEND`), adds a `taunt`
   move, finds sounds with `sound.ts get/look/cut`, declares them in `sfx/sounds.json`, and runs `polish-deploy.ts`, which
   writes `polish.json`: `{ source, cells: { taunt }, sounds: { <slot>: { file, on, gain } }, report }`.
4. **Complete** `POST /api/forge/polish/:id/complete` with it: a new version of the character (its cells and sheet, the taunt
   cells, `sfx/<slot>.mp3`, the same CPU study), refused if the defs play differently or the character was revised or
   deleted meanwhile. `…/fail { error }` leaves the character as it was; `…/release { until, retryAt }` hands it back when the
   agent's account is out of usage (the character loop pauses too); `…/progress { stage }` for the timeline. No answer
   after POLISH_JOB_MINUTES (shared/config.ts, 20; `POLISH_TIMEOUT_MIN` on the worker) + 2 and it goes back in line once.

Backfill: `POST /api/forge/polish/queue { fighterId, forgeJob?, again? }`, or `npx tsx scripts/polish-queue.ts <id>...`
(`--unpolished` lists the characters without sounds or a taunt). forge/live/update.sh waits for running second passes, and
leaves `~/.local/state/sketch-forge/update-waiting` so the worker claims no new one until it has moved.

## A name

Players' typed names come through a second poll loop, beside the jobs and never behind them: `GET /api/forge/names/next`
(same token) gives `{ id, name, player, playerName }`; both judges run on the name alone (`moderateName`, two at a
time, no tools but `./verdict`, a 2 min timeout) and `POST /api/forge/names/:id/verdict { harsh, lenient }` decides it.
Judges that can't run `POST /api/forge/names/:id/release` it and the loop backs off five minutes (Ben is pinged once
per outage). A flagged name goes to the moderation channel. Sessions are kept under `forge/runs/names/<id>/`.

## Running it

`FORGE_TOKEN=... SITE=https://supersketchdudes.com OPENAI_API_KEY=... npx tsx forge/worker.ts`
under `systemd --user` (unit in `forge/forge.service`). Logs one line per tool call per job to stdout and
keeps every job's prompt, session stream, fighter, payload and cells under `forge/runs/<jobId>/`.
