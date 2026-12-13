# SUPER SKETCH DUDES

A platform fighter in the browser. Two to four fighters, percent damage, knockback, blast zones,
stocks. Keyboard or controller, couch or online.

**Play:** https://supersketchdudes.com/

- `DESIGN.md` is what this is and why.
- `CHARACTERS.md` is the roster: every fighter's fantasy, stats and frame data.
- `ARCHITECTURE.md` is how it is built and how to add a fighter or a stage.

## Controls

| | Keyboard 1 | Keyboard 2 | Gamepad |
|---|---|---|---|
| Move | WASD | Arrows | Left stick / d-pad |
| Jump | Space | / | X, Y, or flick the stick up |
| Attack | Left click / F | . | A |
| Special | E / right click | , | B |
| Shield | Shift | Right Shift | LB, RB, LT, RT |
| Smash | hold attack with a direction, or R (+ a direction) | hold attack with a direction, or ; (+ a direction) | flick the stick with A, or the right stick |
| Taunt | T | ' | Back |
| Pause | Esc | Esc | Start |

A direction with attack or special picks the move. On a keyboard, a tap of attack with a direction is
the tilt and holding it is the smash, charging while held; on a gamepad, tilt the stick for a tilt and
flick it (or use the right stick) for a smash. Shield + a direction rolls; shield + down spot-dodges;
shield in the air is an air dodge; shield just before a hit lands parries. Both keyboard players' keys
can be changed in Settings, Controls (PLAYER 1 / PLAYER 2), and so can a gamepad's face and shoulder buttons (pick
JUMP, ATTACK, SPECIAL or SHIELD on its drawing, press the button; menus keep A and B). Keyboard 2 plays as PLAYER 2 in VS BOTS.
Taunt works standing, between moves, for a character that has one (the character generator's second pass gives
it one); there is none on touch. In practice the taunt key is also the helper key: held with shield it resets, with
up or down it sets the dummy's %, with special it wakes the dummy, and a tap on its own taunts.

On a phone or tablet, a match shows touch controls: a stick wherever the left thumb lands, and JUMP, ATTACK,
SPECIAL and SHIELD on the right (plus pause, top left, where the match can pause). They play as keyboard 1: a light
push and a tap of ATTACK is a tilt, ATTACK held is the smash, and a flick of the stick with ATTACK smashes at once;
JUMP with ATTACK is a short hop; SHIELD with a flick rolls or dodges. A key, mouse button or gamepad puts them away
until the next touch. Settings, Controls (opened by a tap) shows them and sets when they show and their size.

## Fighters

The house roster (`client/public/house/`, ids in `shared/house.ts`) is four forged characters that
ship with the game and stand in as CPU opponents and the forge's balance ladder: **WOODSTOVE**,
**SLUGBERT**, **ROCKET** and **WIZARD**. Everything else a player fights is drawn and forged.

## Maps

Every player has MAPS on the title screen: they draw a map on the map pad, the judges look at it,
and the map generator builds it into a stage (docs/MAP-FORGE.md). Who may send one is
`server-data/map-makers.json` (a list of account ids or `"*"`). A ready map can be played from
MAPS, and every room offers its members' ready maps next to the shipped stages in the stage picker
(VS BOTS too: a room of one), each card with its maker's name; the pick names the map's bundle,
which every client in the match loads.

## Development

```
npm install
npm run dev          # Vite on :5175 + server on :3008, open http://localhost:5175/
npm run check        # typecheck + determinism lint + tests
npm run ladder       # CPU vs CPU win-rate matrix
npm run events       # read the wide events (see Wide events below)
npx tsx scripts/killpercents.ts   # kill percent per move, centre and ledge
node scripts/posesheets.mjs       # pose contact sheets into shots/sheets/
node scripts/menushots.mjs        # walk the menus and screenshot them
node scripts/padcheck.mjs         # gamepad smoke test with a fake pad
python3 scripts/vpad.py              # a virtual Xbox pad (uinput) for testing in a real Chrome; usage in its header
node scripts/perfbench.mjs --throttle 4 --dpr 1.25   # frame times on a pretend potato (needs the dev servers)
node scripts/activitycheck.mjs   # the Discord Activity end to end, Discord stubbed (starts its own servers)
node scripts/touchcheck.mjs      # the touch controls on emulated phones with real multi-touch: VS BOTS to a KO, quick match and the Activity against a keyboard (starts its own servers)
node scripts/barscheck.mjs       # the browser's bars on phones, emulated: the iPhone's swipe-up card, Android fullscreen, a desktop untouched (builds, starts its own server)
node scripts/frontdoorcheck.mjs  # guest play, signing in from a guest, the signup age question, /privacy and /terms (starts its own servers)
node scripts/frontcheck.mjs      # the front page on the built server: the title's about tab, PLAY back up, no scrolling in matches or by touch, the old /play/ addresses (builds, starts its own server)
node scripts/homeshots.mjs       # the about sections' screenshots, clip and share image into client/public/ (starts its own servers)
node scripts/crazygamescheck.mjs # the CrazyGames build end to end, CrazyGames stubbed (starts its own servers)
node scripts/crazygames-preflight.mjs [url]   # is the CrazyGames page ready to submit (framing, CRAZYGAMES_GAME_ID, size, time)
scripts/deploy.sh    # build, ship to personal-server, restart pm2 "sketch-battle" (CI runs this on every push to master)
```

## Wide events

Every unit of work leaves one structured record, built up over its life: a page session, each
client's view of an online match, a forge job, an API write, a relay connection,
a room, the relay's view of a match, the server process. They land in `server-data/events.jsonl`,
one snapshot per line; long-lived events are rewritten while they run, so a crash still leaves a
partial record. The same match is on one trace for every participant and the relay:
`m-<room code>-<seed>`. A page session's trace (`s-…`) also carries its API requests and its relay
connection.

```
npm run events -- --since 2h                      # the last two hours, one line each
npm run events -- --trace m-UR49-51853b98         # one match: every client and the relay, in full
npm run events -- --trace s-8d51f9a50963          # one page session and everything filed under it
npm run events -- --level error --since 1d        # what went wrong today
npm run events -- --kind match --grep Kirill -v   # any match Kirill was in
npm run events -- --json --since 30m | jq …       # raw records
ssh ssd-server 'cd ~/sketch-battle && node dist/events.mjs --since 2h'   # on the server
```

`npm run funnel -- --since 14d` counts distinct visitors per source (the session's `source`: referrer host,
`?ref=`, utm_* params) reaching each step from arrival to coming back; `node dist/funnel.mjs` on the server.
`--data <dir>` reads another data dir; `--legacy` also prints the old one-line `client-log.jsonl`
that builds from before wide events still post to. `node scripts/wide-events-check.mjs` plays a
three-browser match against a scratch server and checks the store (usage at the top of the file).

Testing URLs: `?quick=1&p2=cpu&cpu=9&f=brick,wick&stage=rooftops` skips the menus
(`&p1=pad0` uses the first gamepad, `&training=1` starts training, `&boxes=1` shows hitboxes);
`?sheet=sable` opens the pose sheet.
