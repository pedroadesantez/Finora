import type { Settings } from '@finora/shared';
import { useEffect } from 'react';
import { showTheme } from './native';

/** Applies the saved theme and follows the device while the choice is "system". */
export function useTheme(theme: Settings['theme'] | undefined) {
  useEffect(() => {
    if (!theme) return;
    try {
      localStorage.setItem('finora-theme', theme);
    } catch {
      // Storage can be blocked; the theme still applies to this page.
    }
    const media = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const dark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.dataset.theme = dark ? 'dark' : 'light';
      showTheme(dark);
    };
    apply();
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);
}
