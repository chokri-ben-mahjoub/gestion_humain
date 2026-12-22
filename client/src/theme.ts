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
