import { afterEach, describe, expect, it, vi } from "vitest";

interface MockThemeEnvironment {
  storage: Map<string, string>;
  classes: Set<string>;
  dataset: Record<string, string>;
  style: { colorScheme: string };
  metaContent: { value: string };
  setSystemDark: (nextDark: boolean) => void;
}

function setupMockThemeEnvironment(initialSystemDark = false): MockThemeEnvironment {
  const storage = new Map<string, string>();
  const classes = new Set<string>();
  const dataset: Record<string, string> = {};
  const style = { colorScheme: "" };
  const metaContent = { value: "#1952e6" };
  const mediaListeners = new Set<() => void>();

  const mediaQueryList = {
    matches: initialSystemDark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: (event: string, listener: () => void) => {
      if (event === "change") {
        mediaListeners.add(listener);
      }
    },
    removeEventListener: (event: string, listener: () => void) => {
      if (event === "change") {
        mediaListeners.delete(listener);
      }
    },
  };

  const mockWindow = {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
      clear: () => {
        storage.clear();
      },
    },
    matchMedia: vi.fn((query: string) => {
      expect(query).toBe("(prefers-color-scheme: dark)");
      return mediaQueryList;
    }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };

  const mockMeta = {
    setAttribute: (name: string, value: string) => {
      if (name === "content") {
        metaContent.value = value;
      }
    },
    getAttribute: (name: string) => (name === "content" ? metaContent.value : null),
  };

  const mockDocument = {
    documentElement: {
      classList: {
        contains: (token: string) => classes.has(token),
        toggle: (token: string, force?: boolean) => {
          if (force === undefined) {
            if (classes.has(token)) {
              classes.delete(token);
              return false;
            }
            classes.add(token);
            return true;
          }
          if (force) {
            classes.add(token);
            return true;
          }
          classes.delete(token);
          return false;
        },
      },
      dataset,
      style,
    },
    querySelector: (selector: string) =>
      selector === 'meta[name="theme-color"]' ? mockMeta : null,
  };

  vi.stubGlobal("window", mockWindow);
  vi.stubGlobal("document", mockDocument);

  return {
    storage,
    classes,
    dataset,
    style,
    metaContent,
    setSystemDark: (nextDark: boolean) => {
      mediaQueryList.matches = nextDark;
      for (const listener of mediaListeners) {
        listener();
      }
    },
  };
}

describe("theme", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("localStorage 为空或非法值时，readThemePreference() 返回 light", async () => {
    const env = setupMockThemeEnvironment();
    const { THEME_STORAGE_KEY, readThemePreference } = await import("./theme");

    expect(readThemePreference()).toBe("light");

    env.storage.set(THEME_STORAGE_KEY, "");
    expect(readThemePreference()).toBe("light");

    env.storage.set(THEME_STORAGE_KEY, "invalid-theme");
    expect(readThemePreference()).toBe("light");

    env.storage.set(THEME_STORAGE_KEY, "dark");
    expect(readThemePreference()).toBe("dark");

    env.storage.set(THEME_STORAGE_KEY, "system");
    expect(readThemePreference()).toBe("system");
  });

  it("setThemePreference('dark') 与 setThemePreference('light') 正确更新存储、DOM 属性与 theme-color", async () => {
    const env = setupMockThemeEnvironment();
    const { THEME_STORAGE_KEY, setThemePreference } = await import("./theme");

    expect(setThemePreference("dark")).toBe("dark");
    expect(env.storage.get(THEME_STORAGE_KEY)).toBe("dark");
    expect(env.classes.has("dark")).toBe(true);
    expect(env.dataset.theme).toBe("dark");
    expect(env.style.colorScheme).toBe("dark");
    expect(env.metaContent.value).toBe("#141414");

    expect(setThemePreference("light")).toBe("light");
    expect(env.storage.get(THEME_STORAGE_KEY)).toBe("light");
    expect(env.classes.has("dark")).toBe(false);
    expect(env.dataset.theme).toBe("light");
    expect(env.style.colorScheme).toBe("light");
    expect(env.metaContent.value).toBe("#1952e6");
  });

  it("setThemePreference('system') 跟随 matchMedia 并响应系统主题 change 事件", async () => {
    const envDark = setupMockThemeEnvironment(true);
    const themeDark = await import("./theme");

    expect(themeDark.setThemePreference("system")).toBe("dark");
    expect(envDark.storage.get(themeDark.THEME_STORAGE_KEY)).toBe("system");
    expect(envDark.classes.has("dark")).toBe(true);
    expect(envDark.dataset.theme).toBe("dark");
    expect(envDark.style.colorScheme).toBe("dark");
    expect(envDark.metaContent.value).toBe("#141414");

    envDark.setSystemDark(false);
    expect(envDark.classes.has("dark")).toBe(false);
    expect(envDark.dataset.theme).toBe("light");
    expect(envDark.style.colorScheme).toBe("light");
    expect(envDark.metaContent.value).toBe("#1952e6");

    vi.unstubAllGlobals();
    vi.resetModules();

    const envLight = setupMockThemeEnvironment(false);
    const themeLight = await import("./theme");

    expect(themeLight.setThemePreference("system")).toBe("light");
    expect(envLight.classes.has("dark")).toBe(false);
    expect(envLight.dataset.theme).toBe("light");
    expect(envLight.style.colorScheme).toBe("light");
    expect(envLight.metaContent.value).toBe("#1952e6");

    envLight.setSystemDark(true);
    expect(envLight.classes.has("dark")).toBe(true);
    expect(envLight.dataset.theme).toBe("dark");
    expect(envLight.style.colorScheme).toBe("dark");
    expect(envLight.metaContent.value).toBe("#141414");
  });
});
