const KEY = 'theme';
const isDark = () => (localStorage.getItem(KEY) ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')) === 'dark';

export function applyTheme(): boolean {
  const dark = isDark();
  document.documentElement.classList.toggle('dark', dark);
  return dark;
}

export function toggleTheme(): boolean {
  localStorage.setItem(KEY, isDark() ? 'light' : 'dark');
  return applyTheme();
}

/** Le papier reste clair, même quand l'écran est en thème sombre. */
export function lightWhenPrinting(): void {
  addEventListener('beforeprint', () => document.documentElement.classList.remove('dark'));
  addEventListener('afterprint', () => { applyTheme(); });
}
