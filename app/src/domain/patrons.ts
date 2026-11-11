/** Card numbers are assigned by the library. Borrowers never choose one. */

export function nextCardNumber(existing: string[], prefix: string): string {
  let highest = 0;
  for (const card of existing) {
    if (!card.startsWith(prefix)) continue;
    const sequence = Number(card.slice(prefix.length));
    if (Number.isInteger(sequence) && sequence > highest) highest = sequence;
  }
  return `${prefix}${String(highest + 1).padStart(4, "0")}`;
}

export function exactCardQuery(query: string): string {
  return query.trim();
}
