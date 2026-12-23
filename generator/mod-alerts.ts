// Where the character generator tells Ben: flagged characters and names, unjudged ones and sheet fallbacks go to a Discord channel through BenBot.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Judgements, NameVerdict } from "../shared/moderation";

const run = promisify(execFile);
const BENBOT = path.join(os.homedir(), "Projects/benbot/scripts");
const SEND = process.env.DISCORD_SEND ?? path.join(BENBOT, "discord-send");
const JOBS = process.env.BENBOT_JOBS ?? path.join(BENBOT, "jobs");
/**
 * Read by BenBot's moderation-review job (~/Projects/benbot/jobs/moderation-review.md). Outside every checkout: the
 * worker runs from a worktree that moves with each deploy, and the review job must find the queue wherever that is.
 */
export const MODERATION_DIR = process.env.MODERATION_DIR ?? path.join(os.homedir(), "ssd-growth", "moderation");
export const REVIEW_QUEUE = path.join(MODERATION_DIR, "moderation-review.jsonl");
/** The review job's own record of what it has decided. */
export const REVIEWED = path.join(MODERATION_DIR, "moderation-reviewed.jsonl");

export interface Submission { jobId: string; fighterId: string; playerName: string; name: string; drawing: string }

function config(): { channel: string; ping: string } {
  const channel = process.env.MODERATION_CHANNEL, ping = process.env.MODERATION_PING;
  if (!channel || !ping) throw new Error("MODERATION_CHANNEL and MODERATION_PING (a Discord user id) must be set (~/.config/sketch-generator/env)");
  return { channel, ping };
}
/** Checked once at startup so a misconfigured worker doesn't wait for the first flag to find out. */
export const checkAlertConfig = (): void => void config();

async function post(s: Submission, text: string): Promise<void> {
  // the SPOILER_ prefix is what makes Discord blur an attachment
  const file = path.join(path.dirname(s.drawing), `SPOILER_${s.fighterId}.png`);
  fs.copyFileSync(s.drawing, file);
  await run(SEND, [config().channel, "--file", file, "--", text]);
}

/** Anything else the character generator needs Ben to hear about, with a ping. */
export async function tellBen(text: string): Promise<void> {
  await run(SEND, [config().channel, `<@${config().ping}> ${text}`]);
}

/** What the players would call each image, by its file name in the character's cells folder. */
const IMAGES: Record<string, string> = { sheet: "sprite sheet", "taunt-sheet": "taunt picture", "win-sheet": "win pose" };

/** An image Codex couldn't make, once the paid API has answered. Pings Ben only when the API drew it (`apiError` null). */
export async function alertNoCodexImage(i: { fighterId: string; file: string; codexError: string }, apiError: (Error & { code?: string }) | null): Promise<void> {
  const name = process.env.GENERATOR_CHARACTER;
  const which = `${name ? `**${name}** · ` : ""}\`${i.fighterId}\` · ${IMAGES[i.file] ?? i.file}`;
  const codex = `Codex: \`${i.codexError.slice(0, 300)}\``;
  if (!apiError) return tellBen(`⚠️ ${which}: Codex couldn't make it, so the paid API drew it.\n${codex}`);
  const outcome = apiError.code === "moderation_blocked" ? "OpenAI's safety filter refused it on the paid API too" : `the paid API failed too: \`${apiError.message.slice(0, 300)}\``;
  await run(SEND, [config().channel, `${which}: not drawn. Codex couldn't make it, and ${outcome}.\n${codex}`]);
}

const title = (s: Submission) => `**${s.name || "(no name)"}** by ${s.playerName} · \`${s.fighterId}\``;

/** A character at least one judge flagged, whatever came of it. */
export async function alertFlagged(s: Submission, j: Judgements, d: { blocked: boolean; held: boolean; before: number; after: number }): Promise<void> {
  await post(s, [
    title(s),
    `harsh: **${j.harsh.verdict}**: ${j.harsh.reason}`,
    `lenient: **${j.lenient.verdict}**: ${j.lenient.reason}`,
    `${d.blocked ? "🚫 BLOCKED" : d.held ? "⏸ going ahead, held out of Community: @BenBot release or take it down" : "✅ went through"} · reputation ${d.before} → ${d.after}`,
  ].join("\n"));
}

/** A name at least one judge flagged, whatever came of it. */
export async function alertFlaggedName(n: { player: string; playerName: string | null; name: string }, j: Judgements<NameVerdict>, d: { blocked: boolean; before: number; after: number }): Promise<void> {
  await run(SEND, [config().channel, "--", [
    `name **${n.name}** asked for by ${n.playerName ?? "?"} · \`${n.player}\``,
    `harsh: **${j.harsh.verdict}**: ${j.harsh.reason}`,
    `lenient: **${j.lenient.verdict}**: ${j.lenient.reason}`,
    `${d.blocked ? "🚫 REFUSED" : "✅ approved: POST /api/worker/names/take-down {\"player\"} gives them a made-up name"} · reputation ${d.before} → ${d.after}`,
  ].join("\n")]);
}

/** The judges couldn't run, so the character is going to the character generator unjudged: Ben hears now. */
export async function alertUnavailable(s: Submission, why: string): Promise<void> {
  await post(s, `<@${config().ping}> ⚠️ the judges couldn't run, so ${title(s)} is going to the character generator unchecked. BenBot will review it once it's made.\n\`${why.slice(0, 300)}\``);
}

/** An unjudged character, now made, for BenBot's moderation-review job to look at (and take down if it fails). */
export async function queueReview(s: Submission): Promise<void> {
  // the drawing goes with it: the job's run folder belongs to the worker's checkout
  const drawing = path.join(MODERATION_DIR, "drawings", `${s.fighterId}.png`);
  fs.mkdirSync(path.dirname(drawing), { recursive: true });
  fs.copyFileSync(s.drawing, drawing);
  fs.appendFileSync(REVIEW_QUEUE, JSON.stringify({ ...s, drawing, at: Date.now() }) + "\n");
  await run(JOBS, ["run", "moderation-review"]);
}
