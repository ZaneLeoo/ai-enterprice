const { contextBridge, ipcRenderer } = require("electron");

function subscribe(channel, callback) {
  if (typeof callback !== "function") return () => {};
  const listener = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("eapDesktop", {
  isDesktop: true,
  platform: process.platform,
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
  revealInFolder: (root, relativePath) => ipcRenderer.invoke("eap:fs-reveal", root, relativePath),
  openPath: (root, relativePath) => ipcRenderer.invoke("eap:fs-open", root, relativePath),
  saveArtifactToWorkspace: (params) => ipcRenderer.invoke("eap:save-artifact", params),
});
