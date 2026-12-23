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

/** What the site did with a verdict, and what it did to the player's reputation. */
export interface JudgeOutcome { blocked: boolean; held: boolean; before: number; after: number }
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

/** Waits for an alert; one that can't be sent is logged and the job goes on. */
export const sendAlert = (io: { log(tag: string, line: string): void }, tag: string, what: string, alert: Promise<void>): Promise<void> =>
  alert.catch((e) => io.log(tag, `ALERT FAILED (${what}): ${e instanceof Error ? e.message : String(e)}`));

/** The agent's account hit its limit. `resets`: when it said it would reset, if it did; `retryAt`: when claims open again. */
export const alertOutOfUsage = (waiting: "drawings" | "maps", resets: number | null, retryAt: number): Promise<void> =>
  tellBen(`⏸️ the generator agent is out of usage (${resets ? "it resets" : "no reset time given, trying again"} <t:${Math.floor(retryAt / 1000)}:R>): ${waiting} wait in line until then`);

const title = (s: Submission) => `**${s.name || "(no name)"}** by ${s.playerName} · \`${s.fighterId}\``;

/** A character at least one judge flagged, whatever came of it. */
export async function alertFlagged(s: Submission, j: Judgements, d: JudgeOutcome): Promise<void> {
  await post(s, [
    title(s),
    `harsh: **${j.harsh.verdict}**: ${j.harsh.reason}`,
    `lenient: **${j.lenient.verdict}**: ${j.lenient.reason}`,
    `${d.blocked ? "🚫 BLOCKED" : d.held ? "⏸ going ahead, held out of Community: @BenBot release or take it down" : "✅ went through"} · reputation ${d.before} → ${d.after}`,
  ].join("\n"));
}

/** A name at least one judge flagged, whatever came of it. */
export async function alertFlaggedName(n: { player: string; playerName: string | null; name: string }, j: Judgements<NameVerdict>, d: Omit<JudgeOutcome, "held">): Promise<void> {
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
