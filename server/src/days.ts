/** Nombre de jours ouvrés (lundi à vendredi, hors jours fériés) entre deux dates incluses. */
export function workingDays(start: string, end: string, holidays: ReadonlySet<string> = new Set()): number {
  let count = 0;
  for (let t = Date.parse(start); t <= Date.parse(end); t += 86_400_000) {
    const date = new Date(t);
    if (date.getUTCDay() % 6 !== 0 && !holidays.has(date.toISOString().slice(0, 10))) count += 1;
  }
  return count;
}
