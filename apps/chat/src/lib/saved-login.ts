/**
 * “记住密码”的本地存储。浏览器里只保存当前工作站的登录凭据，退出登录或取消勾选即清除。
 */

const STORAGE_KEY = "eap.saved_login";

export type SavedLogin = { username: string; password: string };

export function readSavedLogin(): SavedLogin | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as SavedLogin).username === "string" &&
      typeof (parsed as SavedLogin).password === "string"
    ) {
      return parsed as SavedLogin;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveLogin(value: SavedLogin): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // 隐私模式下写入会失败，忽略即可，不影响登录本身。
  }
}

export function clearSavedLogin(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 同上。
  }
}
