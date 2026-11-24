const { contextBridge, ipcRenderer, webUtils } = require("electron");

function subscribe(channel, callback) {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("eapDesktop", {
  isDesktop: true,
  platform: process.platform,
  capabilities: {
    saveArtifact: true,
    pptxRead: true,
    undoChange: true,
    watchDir: true,
    dropPath: true,
    projectRules: true,
    updateCheck: true,
    nativeTitlebar: process.platform === "win32",
    tray: true,
    globalShortcut: true,
    nativeNotifications: true,
    alwaysOnTop: true,
    taskbarProgress: true,
  },
  getAppInfo: () => ipcRenderer.invoke("eap:app-info"),
  getPreferences: () => ipcRenderer.invoke("eap:get-preferences"),
  updatePreferences: (patch) => ipcRenderer.invoke("eap:update-preferences", patch),
  onPreferencesChanged: (callback) => subscribe("eap:preferences-changed", callback),
  setThemeOverlay: (theme) => ipcRenderer.invoke("eap:set-theme-overlay", theme),
  setProgressBar: (progress) => ipcRenderer.invoke("eap:set-progress-bar", progress),
  notify: (payload) => ipcRenderer.invoke("eap:notify", payload),
  onFocusComposer: (callback) => subscribe("eap:focus-composer", callback),
  onNewChat: (callback) => subscribe("eap:new-chat", callback),
  onOpenSession: (callback) => subscribe("eap:open-session", callback),
  openExternalUrl: (url) => ipcRenderer.invoke("eap:open-external", url),
  selectDirectory: () => ipcRenderer.invoke("eap:choose-folder"),
  recentDirectories: () => ipcRenderer.invoke("eap:recent-folders"),
  activateDirectory: (dirPath) => ipcRenderer.invoke("eap:activate-folder", dirPath),
  lease: (dirPath, mode, sessionId) =>
    ipcRenderer.invoke("eap:workspace-lease", dirPath, mode, sessionId),
  updateMode: (sessionId, mode) => ipcRenderer.invoke("eap:workspace-mode", sessionId, mode),
  release: (sessionId) => ipcRenderer.invoke("eap:workspace-release", sessionId),
  clear: () => ipcRenderer.invoke("eap:workspace-clear"),
  respondApproval: (approvalId, decision) =>
    ipcRenderer.invoke("eap:approval-respond", approvalId, decision),
  onApprovalRequest: (callback) => subscribe("eap:approval-request", callback),
  onApprovalDismissed: (callback) => subscribe("eap:approval-dismissed", callback),
  listDir: (root, relativePath = ".") => ipcRenderer.invoke("eap:fs-list", root, relativePath),
  readPreview: (root, relativePath) => ipcRenderer.invoke("eap:fs-preview", root, relativePath),
  readProjectRules: (root) => ipcRenderer.invoke("eap:read-project-rules", root),
  revealInFolder: (root, relativePath) => ipcRenderer.invoke("eap:fs-reveal", root, relativePath),
  openPath: (root, relativePath) => ipcRenderer.invoke("eap:fs-open", root, relativePath),
  saveArtifactToWorkspace: (params) => ipcRenderer.invoke("eap:save-artifact", params),
  listUndoEntries: (root) => ipcRenderer.invoke("eap:undo-list", root),
  undoFileChange: (root, undoId) => ipcRenderer.invoke("eap:undo-apply", root, undoId),
  watchDirectory: (root, relativePath = ".") =>
    ipcRenderer.invoke("eap:fs-watch", root, relativePath),
  unwatchDirectory: () => ipcRenderer.invoke("eap:fs-unwatch"),
  onDirChanged: (callback) => subscribe("eap:dir-changed", callback),
  getDroppedFilePath: (file) => {
    try {
      return webUtils && typeof webUtils.getPathForFile === "function"
        ? webUtils.getPathForFile(file)
        : "";
    } catch {
      return "";
    }
  },
  resolveDroppedPath: (root, filePath) => ipcRenderer.invoke("eap:fs-resolve-drop", root, filePath),
});
