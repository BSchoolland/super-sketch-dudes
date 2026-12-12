/** "Blaze", "Blaze and Rex", "Blaze, Rex and Mo". */
export const namesList = (names: readonly string[]): string =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;

/**
 * A bonus grant's card (server/bonus.ts): `names` are the affected characters as they're called now, `n` the
 * characters the grant gives.
 */
export function giftWords(n: number, names: readonly string[]): { heading: string; body: string } {
  const back = names.length ? `${namesList(names)} should ${names.length > 1 ? "all " : ""}be in your character list now. ` : "";
  return { heading: "Sorry, character creation broke for a while there!", body: `${back}Here's ${n} extra character generations, use them wisely!` };
}
