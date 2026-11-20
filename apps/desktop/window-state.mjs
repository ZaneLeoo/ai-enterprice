import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";

const DEFAULT_STATE = { width: 1320, height: 860, maximized: false, recentFolders: [] };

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
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export async function saveDesktopState(userDataDir, state) {
  const file = stateFilePath(userDataDir);
  await mkdir(dirname(file), { recursive: true });
  const normalized = {
    width: Math.max(820, Math.round(state.width ?? DEFAULT_STATE.width)),
    height: Math.max(600, Math.round(state.height ?? DEFAULT_STATE.height)),
    maximized: Boolean(state.maximized),
    recentFolders: Array.isArray(state.recentFolders) ? state.recentFolders.slice(0, 8) : [],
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
