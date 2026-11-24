import { useCallback, useSyncExternalStore } from "react";

export type ThemePreference = "light" | "dark" | "system";
export type ResolvedTheme = "light" | "dark";

export const THEME_STORAGE_KEY = "eap.chat.theme";
const LIGHT_THEME_COLOR = "#1952e6";
const DARK_THEME_COLOR = "#141414";

const listeners = new Set<() => void>();
let initialized = false;

function isThemePreference(value: string | null): value is ThemePreference {
  return value === "light" || value === "dark" || value === "system";
}

export function readThemePreference(): ThemePreference {
  if (typeof window === "undefined") return "light";
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(raw) ? raw : "light";
  } catch {
    return "light";
  }
}

export function getSystemTheme(): ResolvedTheme {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  return preference === "system" ? getSystemTheme() : preference;
}

export function applyThemePreference(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference);
  if (typeof document === "undefined") return resolved;

  const root = document.documentElement;
  root.classList.toggle("dark", resolved === "dark");
  root.dataset.theme = resolved;
  root.style.colorScheme = resolved;

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute("content", resolved === "dark" ? DARK_THEME_COLOR : LIGHT_THEME_COLOR);
  }
  if (typeof window !== "undefined") {
    void window.eapDesktop?.setThemeOverlay?.(resolved).catch(() => undefined);
  }
  return resolved;
}

function notifyListeners() {
  for (const listener of listeners) {
    listener();
  }
}

function ensureThemeListeners() {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  if (typeof window.matchMedia === "function") {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleMediaChange = () => {
      if (readThemePreference() === "system") {
        applyThemePreference("system");
        notifyListeners();
      }
    };
    if (typeof media.addEventListener === "function") {
      media.addEventListener("change", handleMediaChange);
    } else if (typeof media.addListener === "function") {
      media.addListener(handleMediaChange);
    }
  }

  window.addEventListener("storage", (event) => {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    applyThemePreference(readThemePreference());
    notifyListeners();
  });
}

export function initTheme(): ResolvedTheme {
  ensureThemeListeners();
  return applyThemePreference(readThemePreference());
}

export function setThemePreference(preference: ThemePreference): ResolvedTheme {
  ensureThemeListeners();
  if (typeof window !== "undefined") {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    } catch {
      // Ignore storage quota or private browsing errors; still apply in-memory theme.
    }
  }
  const resolved = applyThemePreference(preference);
  notifyListeners();
  return resolved;
}

function subscribeTheme(listener: () => void): () => void {
  ensureThemeListeners();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getThemeSnapshot(): string {
  const preference = readThemePreference();
  const resolved = resolveTheme(preference);
  return `${preference}:${resolved}`;
}

function getServerThemeSnapshot(): string {
  return "light:light";
}

export function useThemePreference(): {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setPreference: (next: ThemePreference) => void;
} {
  const snapshot = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getServerThemeSnapshot);
  const [preference, resolved] = snapshot.split(":") as [ThemePreference, ResolvedTheme];
  const setPreference = useCallback((next: ThemePreference) => {
    setThemePreference(next);
  }, []);
  return { preference, resolved, setPreference };
}
