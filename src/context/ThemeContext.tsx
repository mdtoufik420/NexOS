import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from 'react';

export type NexosTheme = 'obsidian' | 'eink';

const THEME_STORAGE_KEY = 'nexos-theme';

interface ThemeContextValue {
  theme: NexosTheme;
  isEink: boolean;
  setTheme: (next: NexosTheme) => void;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

function getInitialTheme(): NexosTheme {
  if (typeof window === 'undefined') return 'obsidian';
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'eink' || stored === 'obsidian') {
      return stored;
    }
  } catch {
    // Ignore storage access restrictions
  }
  return 'obsidian';
}

function applyThemeToRoot(theme: NexosTheme) {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.setAttribute('data-theme', theme);
  if (theme === 'eink') {
    root.classList.add('theme-eink');
    root.classList.remove('dark');
  } else {
    root.classList.remove('theme-eink');
    root.classList.add('dark');
  }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<NexosTheme>(getInitialTheme);

  useEffect(() => {
    applyThemeToRoot(theme);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage access restrictions
    }
  }, [theme]);

  const setTheme = useCallback((next: NexosTheme) => {
    setThemeState(next);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => (prev === 'obsidian' ? 'eink' : 'obsidian'));
  }, []);

  return (
    <ThemeContext.Provider
      value={{
        theme,
        isEink: theme === 'eink',
        setTheme,
        toggleTheme
      }}
    >
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return ctx;
}
