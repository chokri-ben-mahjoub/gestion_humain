/** Nombre de jours ouvrés (lundi à vendredi) entre deux dates incluses. */
export function workingDays(start: string, end: string): number {
  let count = 0;
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86_400_000) {
    const day = new Date(t).getUTCDay();
    if (day !== 0 && day !== 6) count += 1;
  }
  return count;
}
