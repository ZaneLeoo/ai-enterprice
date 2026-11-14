/**
 * 管理后台“记住密码”：仅保存在当前浏览器，取消勾选或退出登录即清除。
 */

const STORAGE_KEY = "eap.saved_admin_login";

export type SavedAdminLogin = { username: string; password: string };

export function readSavedAdminLogin(): SavedAdminLogin | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as SavedAdminLogin).username === "string" &&
      typeof (parsed as SavedAdminLogin).password === "string"
    ) {
      return parsed as SavedAdminLogin;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveAdminLogin(value: SavedAdminLogin): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // 隐私模式下写入会失败，忽略即可。
  }
}

export function clearSavedAdminLogin(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // 同上。
  }
}
