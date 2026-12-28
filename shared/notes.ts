/** How long a note from Ben may be. */
export const NOTE_MAX = 3000;

/** Something Ben wrote to one player, shown once over the title screen on their next visit. */
export interface Note {
  id: string;
  text: string;
  at: string;
}
