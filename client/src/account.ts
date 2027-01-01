import { site } from "./base";
import type { ChosenSettings } from "../../shared/settings";
import { DISCORD_APP_ID, GAME_VERSION, GOOGLE_CLIENT_ID, SESSION_HEADER, VERSION_HEADER, type CommunityCharacter, type CommunitySort, type SharedCharacter, type MakerPage, type FeaturedCharacter, type CharacterHint, type GeneratorStanding, type LastPlayed, type NameStanding, type News, type Played, type Player, type LibraryEntry, isGuest } from "../../shared/account";
import { FRESH_MS, releasesSince, type Fresh, type Release } from "../../shared/releases";
import type { Strokes } from "../../shared/strokes";
import { everywhere, sessionTrace } from "./telemetry/events";

/**
 * Who's playing, remembered in localStorage: a guest the server made on this browser's first visit, or an account.
 * Sign-in is Discord's implicit OAuth grant: the browser goes to Discord, comes back to /auth with an access token in
 * the URL fragment, and `finishSignIn` trades it for a session token with the server. Google is the same round trip
 * with an ID token instead. Or an email and password. A sign-in carries the guest's session, so the
 * server moves what the guest made to the account.
 */
export const account: { session: string | null; player: Player | null } = { session: null, player: null };
/**
 * When this player last played before now, and on which version: null for a brand-new player,
 * undefined until the server has been told they're here. Compare with GAME_VERSION for "what's new".
 */
export let lastPlayed: LastPlayed | null | undefined;
let news: News | null = null;
/** Release cards still to show this visit, oldest first: what came out since a returning player last played. */
export let unseenReleases: Release[] = [];

let settingsArrived: ((kept: ChosenSettings | null) => void) | null = null;
/** What to do with the account's settings each time the server says what they are (settings-sync.ts). */
export function onAccountSettings(take: (kept: ChosenSettings | null) => void): void { settingsArrived = take; }

function played(r: Played): void {
  lastPlayed = r.lastPlayed;
  news = r.news;
  settingsArrived?.(r.settings);
  unseenReleases = releasesSince(r.cardsSeen, GAME_VERSION);
}

/** They closed release `version`'s card: it isn't shown again. */
export function seeCards(version: string): void {
  void api<{ cardsSeen: string }>("/me/cards-seen", { method: "POST", body: JSON.stringify({ version }) })
    .catch((error: unknown) => console.error(`marking the ${version} card seen failed`, error));
}

/** Whether `what` wears a NEW sticker: added since this player's last visit, under FRESH_MS ago, and not opened yet. */
export function isNew(what: Fresh): boolean {
  return !!news && news.fresh.includes(what) && !news.seen.includes(what) && Date.now() - news.since < FRESH_MS;
}

/** They opened `what`: its sticker comes off. */
export function seeNews(what: Fresh): void {
  if (!isNew(what)) return;
  news!.seen.push(what);
  void api<{ news: News | null }>(`/me/news/${what}`, { method: "POST" }).catch((error: unknown) => console.error(`marking ${what} seen failed`, error));
}
let KEY = "sketchbattle.account";
const NONCE_KEY = "sketchbattle.googleNonce";
const PENDING_KEY = "sketchbattle.signingIn";

/** The CrazyGames build keeps its player under its own key: only ever a guest or a CrazyGames player, never the website's account. */
export function keepAccountApart(build: "crazygames"): void {
  KEY = `sketchbattle.${build}.account`;
}

/** True when a saved session was restored. */
export function loadAccount(): boolean {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (saved?.session && saved?.player) { account.session = saved.session; account.player = saved.player; }
  } catch { /* ignore a bad value */ }
  return signedIn();
}
function save(): void {
  localStorage.setItem(KEY, JSON.stringify({ session: account.session, player: account.player }));
}

/** Has a session: a guest or an account. */
export function signedIn(): boolean {
  return !!account.session && !!account.player;
}

export function playingAsGuest(): boolean {
  return !!account.player && isGuest(account.player.id);
}

const authRedirect = (): string => encodeURIComponent(`${location.origin}${site.base}auth`);

export type OAuthProvider = "discord" | "google";
const PROVIDER_NAME: Record<OAuthProvider, string> = { discord: "Discord", google: "Google" };

/** Where the browser goes to sign in with Discord or Google; it comes back to /auth on this site. */
export function oauthSignInUrl(provider: OAuthProvider): string {
  sessionStorage.setItem(PENDING_KEY, provider);
  if (provider === "discord") return `https://discord.com/oauth2/authorize?client_id=${DISCORD_APP_ID}&response_type=token&redirect_uri=${authRedirect()}&scope=identify`;
  // the ID token comes back bound to a nonce kept for the trip
  const nonce = crypto.randomUUID();
  sessionStorage.setItem(NONCE_KEY, nonce);
  return `https://accounts.google.com/o/oauth2/v2/auth?client_id=${GOOGLE_CLIENT_ID}&response_type=id_token&redirect_uri=${authRedirect()}&scope=openid%20profile&nonce=${nonce}&prompt=select_account`;
}

function takePending(): OAuthProvider | null {
  const provider = sessionStorage.getItem(PENDING_KEY) as OAuthProvider | null;
  sessionStorage.removeItem(PENDING_KEY);
  return provider;
}

/**
 * Why the last trip to Discord or Google came back to this tab without a token (Back from a page a
 * school Chromebook blocks), or null. Asked once: the trip is forgotten.
 */
export function unfinishedSignIn(): string | null {
  const provider = takePending();
  return provider && `${PROVIDER_NAME[provider]} sign-in didn't finish. School Chromebooks often block it: try EMAIL & PASSWORD`;
}

/** POSTs JSON with the session, if there is one. Throws the server's own reason when it says no; `what` names the try when it gave none. */
async function ask<T>(path: string, body: object, what: string): Promise<T> {
  const headers: Record<string, string> = { "content-type": "application/json", "x-trace-id": sessionTrace(), [VERSION_HEADER]: GAME_VERSION };
  if (account.session) headers[SESSION_HEADER] = account.session;
  const res = await fetch(`${site.base}api${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(text.startsWith("{") ? (JSON.parse(text) as { error: string }).error : `${what} failed: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

/** Posts credentials to an /auth endpoint and keeps the session it hands back. */
async function authenticate(path: string, body: object): Promise<void> {
  const signedInAs = await ask<{ session: string; player: Player } & Played>(`/auth/${path}`, body, "sign-in");
  account.session = signedInAs.session; account.player = signedInAs.player;
  played(signedInAs);
  save();
}

/** A restored session opening the game: the server notes this visit and says when the last one was. */
export async function markPlayed(): Promise<void> {
  played(await api<Played>("/me/played", { method: "POST" }));
}

/**
 * Back from Discord or Google: the token is in the URL fragment, or the provider's refusal is in the
 * fragment (Google) or query (Discord). Resolves true when a session was made.
 */
export async function finishSignIn(): Promise<boolean> {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ""));
  const query = new URLSearchParams(location.search);
  const accessToken = hash.get("access_token"), idToken = hash.get("id_token");
  const refused = hash.has("error") ? hash : query.has("error") ? query : null;
  const refusal = refused && (refused.get("error_description") ?? refused.get("error"));
  if (!accessToken && !idToken && !refusal) return false;
  const provider = takePending();
  for (const key of ["error", "error_description", "error_uri", "state"]) query.delete(key);
  history.replaceState(null, "", `${site.base}${query.size ? `?${query}` : ""}`);
  if (refusal) throw new Error(`${provider ? PROVIDER_NAME[provider] : "sign-in"} said no: ${refusal}`);
  if (accessToken) await authenticate("discord", { accessToken });
  else {
    const nonce = sessionStorage.getItem(NONCE_KEY);
    sessionStorage.removeItem(NONCE_KEY);
    if (!nonce) {
      // an old sign-in address opened again (a home screen icon, a reopened tab)
      if (signedIn() && !playingAsGuest()) { everywhere("warn", "sign-in", "an old Google sign-in address was opened while signed in"); return false; }
      throw new Error("sign-in expired, try again");
    }
    await authenticate("google", { idToken, nonce });
  }
  return true;
}

export const emailSignIn = (email: string, password: string): Promise<void> => authenticate("login", { email, password });
export const emailSignUp = (email: string, password: string, name: string): Promise<void> => authenticate("signup", { email, password, name });

/** A browser with no session plays as a guest the server names. */
export const guestSignIn = (): Promise<void> => authenticate("guest", {});

/** Local testing only: the server accepts a name when it runs with DEV_LOGIN=1. */
export const devSignIn = (name: string): Promise<void> => authenticate("dev", { name });

/**
 * Inside the Discord Activity: Discord hands over a one-time code (no redirect, no sign-in screen) and the server
 * trades it for the same Discord player the website's sign-in makes. Done on every launch; a session this browser
 * kept from an earlier launch is ended, so launches don't pile sessions up on the server.
 */
export async function activitySignIn(code: string): Promise<void> {
  const earlier = account.session;
  await authenticate("discord/activity", { code });
  if (earlier) endSession(earlier);
}

/**
 * Inside CrazyGames: the CrazyGames user this SDK token says, made or found by the server; from a guest's session, the
 * guest's things move to them. A session this browser kept from before is ended, as in the Activity.
 */
export async function crazyGamesSignIn(token: string): Promise<void> {
  const earlier = account.session;
  await authenticate("crazygames", { token });
  if (earlier) endSession(earlier);
}

/** An account picks the name other players see. */
/** Asks for a new name: it waits for the moderator, and they keep the one they have until it's approved. */
export async function requestName(name: string): Promise<NameStanding> {
  return keepName(await ask<NameStanding>("/me/name", { name }, "asking for a name"));
}

/** Where their name stands; an approved name arrives here. */
export async function nameStanding(): Promise<NameStanding> {
  return keepName(await api<NameStanding>("/me/name"));
}

function keepName(s: NameStanding): NameStanding {
  if (account.player?.id !== s.player.id) throw new Error(`asked about ${account.player?.id}'s name, got ${s.player.id}'s`);
  if (account.player.name !== s.player.name) { account.player = s.player; save(); }
  return s;
}

function endSession(token: string): void {
  void fetch(`${site.base}api/auth/logout`, { method: "POST", headers: { [SESSION_HEADER]: token, "x-trace-id": sessionTrace() } }).catch((error: unknown) => console.error("sign-out request failed", error));
}

export function signOut(): void {
  if (account.session) endSession(account.session);
  account.session = null; account.player = null;
  lastPlayed = undefined; news = null; unseenReleases = [];
  localStorage.removeItem(KEY);
}

/** How far the server's clock is ahead of this one, ms, from the Date header of its responses (whole seconds). */
let serverAhead: number | null = null;
function heardClock(res: Response): void {
  const date = res.headers.get("date");
  if (!date) return;
  const ahead = Date.parse(date) + 500 - Date.now();
  // a second's rounding is noise; only a real jump (the device's clock changed) moves it
  if (serverAhead === null || Math.abs(ahead - serverAhead) > 2000) serverAhead = ahead;
}

/** Now by the server's clock, ms: what server timestamps (a generation's `stageAt`) are measured against. */
export const serverNow = (): number => Date.now() + (serverAhead ?? 0);

/** An API call the server refused: `said` is its `{ error }`, written for the player, when it sent one. */
export class ApiError extends Error {
  readonly said: string | null;
  constructor(path: string, readonly status: number, body: string) {
    super(`${path}: HTTP ${status} ${body.slice(0, 200)}`);
    // the site's refusals are JSON; a proxy's error page isn't, and says nothing for the player
    const said: unknown = body.startsWith("{") ? (JSON.parse(body) as { error?: unknown }).error : null;
    this.said = typeof said === "string" ? said : null;
  }
}

/** fetch with the session header; throws on HTTP errors so callers never see a half result. */
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = { ...(init.headers as Record<string, string> ?? {}), "x-trace-id": sessionTrace(), [VERSION_HEADER]: GAME_VERSION };
  if (account.session) headers[SESSION_HEADER] = account.session;
  if (init.body && !headers["content-type"]) headers["content-type"] = "application/json";
  const res = await fetch(`${site.base}api${path}`, { ...init, headers });
  heardClock(res);
  if (res.status === 401) { signOut(); throw new Error("signed out"); }
  if (!res.ok) throw new ApiError(path, res.status, await res.text());
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

/** A binary the API serves to the signed-in player (a map's drawing), with their session. */
export async function apiBlob(path: string): Promise<Blob> {
  const headers: Record<string, string> = { "x-trace-id": sessionTrace() };
  if (account.session) headers[SESSION_HEADER] = account.session;
  const res = await fetch(`${site.base}api${path}`, { headers });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return res.blob();
}

/** One of a player's characters or maps in COMMUNITY: how their page is asked for. */
export interface MakerOf { kind: "character" | "map"; id: string }
export const makerPage = (of: MakerOf): Promise<MakerPage> => api<MakerPage>(`/maker/${of.kind}/${encodeURIComponent(of.id)}`);

export const library = {
  list: () => api<{ player: Player; characters: LibraryEntry[]; standing: GeneratorStanding }>("/library"),
  /** `n` random contenders for the brawl, none of `not`; a house fighter comes with no bundleUrl. */
  sample: (n: number, not: string[]) => api<{ characters: { id: string; name: string | null; bundleUrl: string | null }[] }>(`/characters/sample?n=${n}&not=${not.join(",")}`),
  dummy: () => api<{ character: LibraryEntry | null }>("/dummy"),
  remove: (id: string) => api<void>(`/library/${id}`, { method: "DELETE" }),
  setPublic: (id: string, pub: boolean) => api<{ character: LibraryEntry }>(`/library/${id}`, { method: "PATCH", body: JSON.stringify({ public: pub }) }),
  save: (id: string) => api<{ saved: boolean }>(`/library/saved/${id}`, { method: "POST" }),
  unsave: (id: string) => api<{ saved: boolean }>(`/library/saved/${id}`, { method: "DELETE" }),
  favorite: (id: string, on: boolean) => api<{ favorite: boolean }>(`/library/favorites/${id}`, { method: on ? "POST" : "DELETE" }),
  /** One shareable character, by id (a share link's, or one clicked in the brawl): 404 once it's private, held or gone. */
  shared: (id: string) => api<{ character: SharedCharacter }>(`/characters/shared/${encodeURIComponent(id)}`),
  /** `picker`: the caller may pick what leads BEST. */
  community: (sort: CommunitySort, page: number, q = "") => api<{ characters: CommunityCharacter[]; pages: number; picker: boolean }>(`/characters/community?sort=${sort}&page=${page}&q=${encodeURIComponent(q)}`),
  setBest: (id: string, best: boolean) => api<{ best: boolean }>(`/characters/community/${id}/best`, { method: "POST", body: JSON.stringify({ best }) }),
  featured: () => api<{ characters: FeaturedCharacter[]; made: number }>("/characters/featured"),
  /** `hint` is what the player typed on the describe page; the character generator's design pass reads it. */
  create: (png: string, strokes: Strokes | null, hint: CharacterHint, pub: boolean) => api<{ character: LibraryEntry; standing: GeneratorStanding }>("/characters", { method: "POST", body: JSON.stringify({ png, strokes, ...hint, public: pub }) }),
  /** TRY AGAIN on a character that failed through no fault of the player's (`retryable`): free, once. */
  retry: (id: string) => api<{ character: LibraryEntry; standing: GeneratorStanding }>(`/characters/${id}/retry`, { method: "POST" }),
  get: (id: string) => api<{ character: LibraryEntry }>(`/characters/${id}`),
  /** ADD SOUNDS: the generator's second pass on their own character from before it. */
  addSounds: (id: string) => api<{ job: { id: string } }>(`/characters/${id}/sounds`, { method: "POST" }),
  /** Admins only: start today's allowance over. */
  resetAllowance: () => api<{ standing: GeneratorStanding }>("/characters/allowance/reset", { method: "POST" }),
  closeBonus: () => api<{ standing: GeneratorStanding }>("/characters/bonus/close", { method: "POST" }),
};
