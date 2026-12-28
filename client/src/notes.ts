import { account, api } from "./account";
import type { Note } from "../../shared/notes";

/** The session whose unseen notes have been fetched: once a visit, per account. */
let checkedFor: string | null = null;

/** Notes from Ben this player hasn't seen yet, oldest first; empty after the first call this visit. */
export async function unseenNotes(): Promise<Note[]> {
  if (!account.session || checkedFor === account.session) return [];
  checkedFor = account.session;
  return (await api<{ notes: Note[] }>("/notes/unseen")).notes;
}

/** They've read this note. */
export function markNoteSeen(note: Note): void {
  void api<void>("/notes/seen", { method: "POST", body: JSON.stringify({ ids: [note.id] }) }).catch((error: unknown) => console.error(`marking note ${note.id} seen failed`, error));
}
