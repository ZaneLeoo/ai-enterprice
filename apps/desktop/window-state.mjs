import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

export const ALLOWED_GLOBAL_SHORTCUTS = [
  "Alt+Space",
  "CommandOrControl+Shift+Space",
  "CommandOrControl+Alt+K",
  "Alt+Q",
];

export const DEFAULT_DESKTOP_PREFERENCES = {
  closeToTray: true,
  globalShortcutEnabled: true,
  globalShortcut: "Alt+Space",
  notificationsEnabled: true,
  alwaysOnTop: false,
  launchAtLogin: false,
  theme: "light",
};

const DEFAULT_STATE = {
  width: 1320,
  height: 860,
  maximized: false,
  recentFolders: [],
  ...DEFAULT_DESKTOP_PREFERENCES,
};

export function normalizeGlobalShortcut(value) {
  if (typeof value === "string" && ALLOWED_GLOBAL_SHORTCUTS.includes(value)) {
    return value;
  }
  return DEFAULT_DESKTOP_PREFERENCES.globalShortcut;
}

export function normalizeDesktopPreferences(raw = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  return {
    closeToTray:
      typeof input.closeToTray === "boolean"
        ? input.closeToTray
        : DEFAULT_DESKTOP_PREFERENCES.closeToTray,
    globalShortcutEnabled:
      typeof input.globalShortcutEnabled === "boolean"
        ? input.globalShortcutEnabled
        : DEFAULT_DESKTOP_PREFERENCES.globalShortcutEnabled,
    globalShortcut: normalizeGlobalShortcut(input.globalShortcut),
    notificationsEnabled:
      typeof input.notificationsEnabled === "boolean"
        ? input.notificationsEnabled
        : DEFAULT_DESKTOP_PREFERENCES.notificationsEnabled,
    alwaysOnTop:
      typeof input.alwaysOnTop === "boolean"
        ? input.alwaysOnTop
        : DEFAULT_DESKTOP_PREFERENCES.alwaysOnTop,
    launchAtLogin:
      typeof input.launchAtLogin === "boolean"
        ? input.launchAtLogin
        : DEFAULT_DESKTOP_PREFERENCES.launchAtLogin,
    theme: input.theme === "dark" ? "dark" : "light",
  };
}

export function stateFilePath(userDataDir) {
  return join(userDataDir, "eap-desktop-state.json");
}

export async function loadDesktopState(userDataDir) {
  try {
    const raw = await readFile(stateFilePath(userDataDir), "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...DEFAULT_STATE };
    const width =
      typeof parsed.width === "number" && parsed.width >= 820 && parsed.width <= 3840
        ? Math.round(parsed.width)
        : DEFAULT_STATE.width;
    const height =
      typeof parsed.height === "number" && parsed.height >= 600 && parsed.height <= 2160
        ? Math.round(parsed.height)
        : DEFAULT_STATE.height;
    const recentFolders = Array.isArray(parsed.recentFolders)
      ? parsed.recentFolders.filter((item) => typeof item === "string" && item.trim()).slice(0, 8)
      : [];
    return {
      width,
      height,
      maximized: Boolean(parsed.maximized),
      recentFolders,
      ...normalizeDesktopPreferences(parsed),
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export async function saveDesktopState(userDataDir, state) {
  const file = stateFilePath(userDataDir);
  await mkdir(dirname(file), { recursive: true });
  const prefs = normalizeDesktopPreferences(state);
  const normalized = {
    width: Math.max(820, Math.round(state.width ?? DEFAULT_STATE.width)),
    height: Math.max(600, Math.round(state.height ?? DEFAULT_STATE.height)),
    maximized: Boolean(state.maximized),
    recentFolders: Array.isArray(state.recentFolders) ? state.recentFolders.slice(0, 8) : [],
    ...prefs,
  };
  await writeFile(file, JSON.stringify(normalized, null, 2), "utf8");
}

export function rememberFolder(recentFolders, folderPath) {
  const lowered = process.platform === "win32" ? folderPath.toLowerCase() : folderPath;
  const deduped = (recentFolders ?? []).filter(
    (item) => (process.platform === "win32" ? item.toLowerCase() : item) !== lowered,
  );
  return [folderPath, ...deduped].slice(0, 8);
}
