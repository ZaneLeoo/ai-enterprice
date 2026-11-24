export type DesktopPermissionMode = "ask" | "guarded" | "allow";
export type ExecutionMode = "cloud" | "local";

export type DesktopFolder = {
  path: string;
  name: string;
};

export type DesktopRecentFolder = DesktopFolder & {
  exists: boolean;
};

export type DesktopApprovalOperation =
  "list" | "search" | "read" | "edit" | "write" | "rename" | "delete" | "save_artifact";

export type DesktopApprovalRequest = {
  approvalId: string;
  sessionId: string;
  runId: string;
  taskId: string;
  operation: DesktopApprovalOperation;
  path: string;
  newPath?: string | null | undefined;
  exists?: boolean | undefined;
  diff?: string | null | undefined;
  query?: string | null | undefined;
  artifactBytes?: number | undefined;
  mode: DesktopPermissionMode;
};

export type DesktopArtifactSaveParams = {
  rootPath: string;
  downloadUrl: string;
  filename: string;
  sessionId: string;
  artifactId: string;
  mode: DesktopPermissionMode;
  bytes?: number | undefined;
  auto?: boolean | undefined;
};

export type DesktopArtifactSaveResult = {
  saved: boolean;
  declined?: boolean | undefined;
  relativePath?: string | undefined;
  bytes?: number | undefined;
  switchMode?: DesktopPermissionMode | undefined;
};

export type DesktopDirEntry = {
  name: string;
  relativePath: string;
  type: "file" | "directory";
  size: number;
  mtimeMs: number;
  ext: string;
};

export type DesktopSpreadsheetSheet = {
  name: string;
  totalRows: number;
  rows: string[][];
};

export type DesktopFilePreview =
  | {
      kind: "markdown" | "code" | "json";
      relativePath: string;
      size: number;
      mtimeMs: number;
      ext: string;
      content: string;
      truncated?: boolean | undefined;
    }
  | {
      kind: "spreadsheet";
      relativePath: string;
      size: number;
      mtimeMs: number;
      ext: string;
      sheets: DesktopSpreadsheetSheet[];
      truncated?: boolean | undefined;
    }
  | {
      kind: "pdf";
      relativePath: string;
      size: number;
      mtimeMs: number;
      ext: string;
      base64: string;
    }
  | {
      kind: "image";
      relativePath: string;
      size: number;
      mtimeMs: number;
      ext: string;
      mimeType: string;
      dataUrl: string;
    }
  | {
      kind: "binary";
      relativePath: string;
      size: number;
      mtimeMs: number;
      ext: string;
      message: string;
    };

export type DesktopProjectRules = {
  filename: string;
  content: string;
  bytes: number;
  truncated: boolean;
};

export type DesktopLeaseReceipt = {
  workspaceId: string;
  root: string;
  name: string;
  mode: DesktopPermissionMode;
  projectRules?: DesktopProjectRules | null | undefined;
};

export type DesktopCapabilities = {
  saveArtifact?: boolean | undefined;
  pptxRead?: boolean | undefined;
  undoChange?: boolean | undefined;
  watchDir?: boolean | undefined;
  dropPath?: boolean | undefined;
  projectRules?: boolean | undefined;
  updateCheck?: boolean | undefined;
  nativeTitlebar?: boolean | undefined;
  tray?: boolean | undefined;
  globalShortcut?: boolean | undefined;
  nativeNotifications?: boolean | undefined;
  alwaysOnTop?: boolean | undefined;
  taskbarProgress?: boolean | undefined;
};

export type DesktopPreferences = {
  closeToTray: boolean;
  globalShortcutEnabled: boolean;
  globalShortcut: string;
  notificationsEnabled: boolean;
  alwaysOnTop: boolean;
  launchAtLogin: boolean;
  launchAtLoginSupported: boolean;
  shortcutRegistered: boolean;
  allowedShortcuts: string[];
  theme: "light" | "dark";
};

export type DesktopPreferencesPatch = Partial<
  Pick<
    DesktopPreferences,
    | "closeToTray"
    | "globalShortcutEnabled"
    | "globalShortcut"
    | "notificationsEnabled"
    | "alwaysOnTop"
    | "launchAtLogin"
  >
>;

export type DesktopNotificationPayload = {
  title: string;
  body: string;
  sessionId?: string | undefined;
  force?: boolean | undefined;
};

export type DesktopAppInfo = {
  name: string;
  version: string;
};

export type DesktopUndoEntry = {
  undoId: string;
  path: string;
  newPath?: string | null | undefined;
  action: "created" | "edited" | "written" | "renamed" | "deleted";
  createdAt: number;
  undone: boolean;
};

export type DesktopBridge = {
  isDesktop: true;
  platform: string;
  capabilities?: DesktopCapabilities | undefined;
  getAppInfo?: () => Promise<DesktopAppInfo>;
  getPreferences?: () => Promise<DesktopPreferences>;
  updatePreferences?: (patch: DesktopPreferencesPatch) => Promise<DesktopPreferences>;
  onPreferencesChanged?: (callback: (prefs: DesktopPreferences) => void) => () => void;
  setThemeOverlay?: (theme: "light" | "dark") => Promise<{ ok: boolean }>;
  setProgressBar?: (progress: number) => Promise<{ ok: boolean }>;
  notify?: (payload: DesktopNotificationPayload) => Promise<{ shown: boolean }>;
  onFocusComposer?: (callback: () => void) => () => void;
  onNewChat?: (callback: () => void) => () => void;
  onOpenSession?: (callback: (payload: { sessionId: string }) => void) => () => void;
  openExternalUrl?: (url: string) => Promise<{ ok: boolean }>;
  selectDirectory: () => Promise<DesktopFolder | null>;
  recentDirectories: () => Promise<DesktopRecentFolder[]>;
  activateDirectory: (dirPath: string) => Promise<DesktopFolder>;
  lease: (
    dirPath: string,
    mode: DesktopPermissionMode,
    sessionId: string,
  ) => Promise<DesktopLeaseReceipt>;
  updateMode: (
    sessionId: string,
    mode: DesktopPermissionMode,
  ) => Promise<{ ok: boolean; mode: DesktopPermissionMode }>;
  release: (sessionId: string) => Promise<void>;
  clear: () => Promise<void>;
  respondApproval: (
    approvalId: string,
    decision: { approved: boolean; switchMode?: DesktopPermissionMode | undefined },
  ) => Promise<{ resolved: boolean }>;
  onApprovalRequest: (callback: (request: DesktopApprovalRequest) => void) => () => void;
  onApprovalDismissed: (
    callback: (payload: { approvalId: string; reason: string }) => void,
  ) => () => void;
  listDir: (root: string, relativePath?: string) => Promise<DesktopDirEntry[]>;
  readPreview: (root: string, relativePath: string) => Promise<DesktopFilePreview>;
  readProjectRules?: (root: string) => Promise<DesktopProjectRules | null>;
  revealInFolder: (root: string, relativePath: string) => Promise<{ ok: boolean }>;
  openPath: (root: string, relativePath: string) => Promise<{ ok: boolean }>;
  saveArtifactToWorkspace?: (
    params: DesktopArtifactSaveParams,
  ) => Promise<DesktopArtifactSaveResult>;
  listUndoEntries?: (root: string) => Promise<DesktopUndoEntry[]>;
  undoFileChange?: (root: string, undoId: string) => Promise<{ ok: boolean; message: string }>;
  watchDirectory?: (root: string, relativePath?: string) => Promise<{ ok: boolean }>;
  unwatchDirectory?: () => Promise<{ ok: boolean }>;
  onDirChanged?: (
    callback: (payload: { root: string; relativePath: string }) => void,
  ) => () => void;
  getDroppedFilePath?: (file: File) => string;
  resolveDroppedPath?: (root: string, filePath: string) => Promise<{ relativePath: string }>;
};

export const PERMISSION_TIERS: readonly {
  value: DesktopPermissionMode;
  label: string;
  description: string;
}[] = [
  {
    value: "ask",
    label: "严格确认",
    description: "每次读取、搜索与写入前都需要你确认",
  },
  {
    value: "guarded",
    label: "写入确认",
    description: "默认 · 读取与搜索自动执行，新建、修改或删除前确认",
  },
  {
    value: "allow",
    label: "完全允许",
    description: "授权目录内所有文件读写直接执行",
  },
];

export const DEFAULT_PERMISSION_MODE: DesktopPermissionMode = "guarded";

declare global {
  interface Window {
    eapDesktop?: DesktopBridge | undefined;
  }
}

export function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === "undefined") return null;
  return window.eapDesktop?.isDesktop ? window.eapDesktop : null;
}

const SESSION_PREFS_KEY = "eap.desktop.session_workspaces.v1";

export type SavedSessionWorkspace = {
  mode: ExecutionMode;
  folderPath?: string | undefined;
  folderName?: string | undefined;
  permissionMode: DesktopPermissionMode;
};

function readAllPrefs(): Record<string, SavedSessionWorkspace> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(SESSION_PREFS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, SavedSessionWorkspace>)
      : {};
  } catch {
    return {};
  }
}

export function loadSessionWorkspace(sessionId: string): SavedSessionWorkspace | null {
  const entry = readAllPrefs()[sessionId];
  if (!entry) return null;
  const permissionMode: DesktopPermissionMode =
    entry.permissionMode === "ask" ||
    entry.permissionMode === "guarded" ||
    entry.permissionMode === "allow"
      ? entry.permissionMode
      : DEFAULT_PERMISSION_MODE;
  return {
    mode: entry.mode === "local" ? "local" : "cloud",
    folderPath: typeof entry.folderPath === "string" ? entry.folderPath : undefined,
    folderName: typeof entry.folderName === "string" ? entry.folderName : undefined,
    permissionMode,
  };
}

export function saveSessionWorkspace(sessionId: string, value: SavedSessionWorkspace): void {
  if (typeof window === "undefined") return;
  try {
    const all = readAllPrefs();
    all[sessionId] = value;
    const keys = Object.keys(all);
    if (keys.length > 80) {
      for (const stale of keys.slice(0, keys.length - 80)) delete all[stale];
    }
    window.localStorage.setItem(SESSION_PREFS_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota or private mode failures.
  }
}
