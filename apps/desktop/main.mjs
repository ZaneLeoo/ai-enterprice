import { readFileSync } from "node:fs";
import { join } from "node:path";
import { app, BrowserWindow, dialog, session, shell } from "electron";
import parseChatUrl from "./chat-url.mjs";

function protectNavigation(contents, chatOrigin) {
  const isChatOrigin = (value) => {
    const url = URL.parse(value);
    return url?.origin === chatOrigin && ["http:", "https:"].includes(url.protocol);
  };

  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame && !isChatOrigin(event.url)) event.preventDefault();
  });
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame && !isChatOrigin(event.url)) event.preventDefault();
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (isChatOrigin(url)) return { action: "allow" };
    const target = URL.parse(url);
    if (target && ["http:", "https:"].includes(target.protocol)) {
      void shell.openExternal(target.href).catch(() => {});
    }
    return { action: "deny" };
  });
  contents.on("did-create-window", (child) => protectNavigation(child.webContents, chatOrigin));
}

async function start() {
  const manifest = JSON.parse(readFileSync(join(app.getAppPath(), "package.json"), "utf8"));
  const chatUrl = parseChatUrl(app.isPackaged ? manifest.eapChatUrl : process.env.EAP_CHAT_URL);
  const window = new BrowserWindow({
    title: "EAP 工作助手",
    width: 1240,
    height: 840,
    autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });

  const allowPermission = (permission, address) =>
    permission === "clipboard-sanitized-write" && URL.parse(address)?.origin === chatUrl.origin;
  session.defaultSession.setPermissionCheckHandler((_contents, permission, origin) =>
    allowPermission(permission, origin),
  );
  session.defaultSession.setPermissionRequestHandler((_contents, permission, respond, details) => {
    respond(allowPermission(permission, details.requestingUrl));
  });
  protectNavigation(window.webContents, chatUrl.origin);
  try {
    await window.loadURL(chatUrl.href);
  } catch {
    if (!window.isDestroyed()) {
      await dialog.showMessageBox(window, {
        type: "error",
        message: "无法打开 EAP Chat",
        detail: `请检查 EAP 服务及网络连接。\n${chatUrl.origin}`,
      });
      window.close();
    }
  }
}

app.on("window-all-closed", () => app.quit());
void app
  .whenReady()
  .then(start)
  .catch((error) => {
    dialog.showErrorBox("无法启动 EAP 工作助手", error.message);
    app.quit();
  });
