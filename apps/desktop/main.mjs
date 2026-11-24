import { randomBytes, randomUUID } from "node:crypto";
import { watch as fsWatch } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  Notification,
  shell,
  Tray,
} from "electron";
import parseChatUrl from "./chat-url.mjs";
import {
  ALLOWED_GLOBAL_SHORTCUTS,
  loadDesktopState,
  normalizeDesktopPreferences,
  rememberFolder,
  saveDesktopState,
} from "./window-state.mjs";
import {
  MAX_ARTIFACT_BYTES,
  PERMISSION_MODES,
  checkedRelative,
  inspect,
  listDirectory,
  performFileTask,
  pickAvailableRelativePath,
  readLocalPreview,
  readRawFilePath,
  readWorkspaceProjectRules,
  safeSegments,
  sanitizeArtifactFilename,
  saveBinaryToWorkspace,
  undoWorkspaceChange,
} from "./workspace-files.mjs";
import { shutdownPdfEngine } from "./workspace-parsers.mjs";

const UUID_RE = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const ARTIFACT_DOWNLOAD_PATH_RE =
  /^\/api\/v1\/(?:artifacts|sandbox\/files)\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/download$/iu;
const TITLEBAR_OVERLAY_HEIGHT = 38;

if (process.platform === "win32") {
  app.setAppUserModelId("com.qihaoai.desktop");
}

function escapeHtml(text) {
  return String(text)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildOfflineFallbackUrl(targetUrl, isDark) {
  const bg = isDark ? "#111113" : "#f5f6f8";
  const card = isDark ? "#1a1a1d" : "#ffffff";
  const border = isDark ? "rgba(255,255,255,0.09)" : "rgba(15,23,42,0.08)";
  const fg = isDark ? "#f3f4f6" : "#111827";
  const muted = isDark ? "#9ca3af" : "#667085";
  const btnBg = isDark ? "#f4f4f5" : "#18181b";
  const btnFg = isDark ? "#111113" : "#ffffff";
  const safeHref = escapeHtml(targetUrl.href);
  const safeOrigin = escapeHtml(targetUrl.origin);

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>企好AI - 连接异常</title>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body { height: 100%; font-family: "Microsoft YaHei", "Segoe UI", system-ui, sans-serif; background: ${bg}; color: ${fg}; user-select: none; }
  .bar { height: ${TITLEBAR_OVERLAY_HEIGHT}px; -webkit-app-region: drag; display: flex; align-items: center; padding: 0 14px; font-size: 12.5px; font-weight: 600; color: ${muted}; }
  .wrap { height: calc(100% - ${TITLEBAR_OVERLAY_HEIGHT}px); display: flex; align-items: center; justify-content: center; padding: 24px; }
  .card { width: 100%; max-width: 420px; background: ${card}; border: 1px solid ${border}; border-radius: 16px; padding: 28px 26px; box-shadow: 0 10px 30px rgba(15,23,42,0.08); text-align: center; }
  h1 { font-size: 17px; font-weight: 600; margin-bottom: 10px; }
  p { font-size: 13px; line-height: 1.6; color: ${muted}; margin-bottom: 14px; }
  .origin { display: inline-block; font-family: ui-monospace, Consolas, monospace; font-size: 12px; padding: 4px 10px; border-radius: 8px; background: ${bg}; color: ${fg}; margin-bottom: 20px; user-select: text; word-break: break-all; }
  .btn { display: inline-flex; align-items: center; justify-content: center; height: 38px; padding: 0 22px; border-radius: 10px; background: ${btnBg}; color: ${btnFg}; font-size: 13.5px; font-weight: 500; text-decoration: none; transition: opacity .15s; }
  .btn:hover { opacity: 0.9; }
</style>
</head>
<body>
  <div class="bar">企好AI</div>
  <div class="wrap">
    <div class="card">
      <h1>暂时无法连接到企好AI 服务</h1>
      <p>请确认企业内网连接正常、服务端已启动后点击下方按钮重新连接。</p>
      <div class="origin">${safeOrigin}</div>
      <div><a class="btn" href="${safeHref}">重新连接</a></div>
    </div>
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function titleBarOverlayOptions(theme) {
  const isDark = theme === "dark";
  return {
    color: "#00000000",
    symbolColor: isDark ? "#e4e4e7" : "#18181b",
    height: TITLEBAR_OVERLAY_HEIGHT,
  };
}

function formatShortcutLabel(shortcut) {
  return String(shortcut).replace("CommandOrControl", "Ctrl");
}

function protectNavigation(contents, chatOrigin, allowFallbackCheck) {
  const isChatOrigin = (value) => {
    const url = URL.parse(value);
    return url?.origin === chatOrigin && ["http:", "https:"].includes(url.protocol);
  };

  contents.on("will-frame-navigate", (event) => {
    if (event.isMainFrame && !isChatOrigin(event.url) && !allowFallbackCheck(event.url)) {
      event.preventDefault();
    }
  });
  contents.on("will-redirect", (event) => {
    if (event.isMainFrame && !isChatOrigin(event.url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (isChatOrigin(url)) return { action: "allow" };
    const target = URL.parse(url);
    if (target && ["http:", "https:"].includes(target.protocol)) {
      void shell.openExternal(target.href).catch(() => {});
    }
    return { action: "deny" };
  });
  contents.on("did-create-window", (child) =>
    protectNavigation(child.webContents, chatOrigin, () => false),
  );
}

async function normalizeDirectory(rawPath) {
  const root = await realpath(rawPath);
  if (dirname(root) === root || root.startsWith("\\\\")) {
    throw new Error("请选择具体的本机工作区目录，不能选择磁盘根目录或网络共享目录。");
  }
  await inspect(root, ".");
  return root;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

let isQuitting = false;
let tray = null;

app.on("before-quit", () => {
  isQuitting = true;
  if (tray) {
    tray.destroy();
    tray = null;
  }
});

app.on("will-quit", () => {
  globalShortcut.unregisterAll();
});

async function start() {
  const manifest = JSON.parse(await readFile(join(app.getAppPath(), "package.json"), "utf8"));
  const chatUrl = parseChatUrl(app.isPackaged ? manifest.eapChatUrl : process.env.EAP_CHAT_URL);
  const userDataDir = app.getPath("userData");
  let desktopState = await loadDesktopState(userDataDir);

  const iconPngPath = join(import.meta.dirname, "assets", "icon.png");
  const iconTrayPath = join(
    import.meta.dirname,
    "assets",
    process.platform === "win32" ? "icon.ico" : "icon.png",
  );
  const isWin = process.platform === "win32";
  const initialDark = desktopState.theme === "dark";

  const window = new BrowserWindow({
    title: "企好AI",
    icon: iconPngPath,
    width: desktopState.width,
    height: desktopState.height,
    minWidth: 820,
    minHeight: 600,
    show: false,
    backgroundColor: initialDark ? "#111113" : "#f5f6f8",
    autoHideMenuBar: true,
    ...(isWin
      ? {
          titleBarStyle: "hidden",
          titleBarOverlay: titleBarOverlayOptions(desktopState.theme),
        }
      : {}),
    webPreferences: {
      preload: join(import.meta.dirname, "preload.cjs"),
      partition: "persist:eap-desktop",
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webviewTag: false,
    },
  });

  if (desktopState.alwaysOnTop) {
    window.setAlwaysOnTop(true, "floating");
  }
  if (desktopState.maximized) window.maximize();

  window.once("ready-to-show", () => {
    if (!window.isDestroyed()) window.show();
  });

  const contents = window.webContents;
  const webSession = contents.session;
  const isTrusted = (address) => URL.parse(address)?.origin === chatUrl.origin;

  let activeOfflineUrl = null;
  let activeGlobalShortcut = null;
  let shortcutRegistered = false;
  let notifiedTrayOnce = false;

  const showAndFocusWindow = ({ focusComposer = false } = {}) => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    if (!window.isVisible()) window.show();
    window.focus();
    if (focusComposer && !contents.isDestroyed() && isTrusted(contents.getURL())) {
      contents.send("eap:focus-composer");
    }
  };

  const currentPreferencesPayload = () => {
    const prefs = normalizeDesktopPreferences(desktopState);
    const loginSettings = app.isPackaged ? app.getLoginItemSettings() : null;
    return {
      ...prefs,
      launchAtLogin: loginSettings ? Boolean(loginSettings.openAtLogin) : prefs.launchAtLogin,
      launchAtLoginSupported: app.isPackaged,
      shortcutRegistered,
      allowedShortcuts: [...ALLOWED_GLOBAL_SHORTCUTS],
    };
  };

  const broadcastPreferences = () => {
    if (!contents.isDestroyed() && isTrusted(contents.getURL())) {
      contents.send("eap:preferences-changed", currentPreferencesPayload());
    }
  };

  const syncGlobalShortcut = () => {
    if (activeGlobalShortcut) {
      globalShortcut.unregister(activeGlobalShortcut);
      activeGlobalShortcut = null;
    }
    shortcutRegistered = false;
    if (!desktopState.globalShortcutEnabled) return;
    const candidate = desktopState.globalShortcut;
    try {
      const ok = globalShortcut.register(candidate, () => {
        if (window.isDestroyed()) return;
        if (!window.isVisible() || window.isMinimized() || !window.isFocused()) {
          showAndFocusWindow({ focusComposer: true });
        } else if (desktopState.closeToTray) {
          window.hide();
        } else {
          window.minimize();
        }
      });
      if (ok) {
        activeGlobalShortcut = candidate;
        shortcutRegistered = true;
      }
    } catch {
      shortcutRegistered = false;
    }
  };

  const applyPreferencesPatch = async (patch) => {
    const nextPrefs = normalizeDesktopPreferences({ ...desktopState, ...(patch ?? {}) });
    desktopState = { ...desktopState, ...nextPrefs };
    if (!window.isDestroyed()) {
      window.setAlwaysOnTop(desktopState.alwaysOnTop, "floating");
    }
    if (app.isPackaged && typeof patch?.launchAtLogin === "boolean") {
      try {
        app.setLoginItemSettings({ openAtLogin: desktopState.launchAtLogin });
      } catch {
        // Ignore OS policy restrictions on startup items.
      }
    }
    syncGlobalShortcut();
    rebuildTrayMenu();
    await saveDesktopState(userDataDir, desktopState).catch(() => {});
    const payload = currentPreferencesPayload();
    broadcastPreferences();
    return payload;
  };

  const rebuildTrayMenu = () => {
    if (!tray) return;
    const shortcutHint = desktopState.globalShortcutEnabled
      ? `（${formatShortcutLabel(desktopState.globalShortcut)}）`
      : "";
    const menu = Menu.buildFromTemplate([
      {
        label: `打开企好AI${shortcutHint}`,
        click: () => showAndFocusWindow({ focusComposer: true }),
      },
      {
        label: "新建对话",
        click: () => {
          showAndFocusWindow();
          if (!contents.isDestroyed() && isTrusted(contents.getURL())) {
            contents.send("eap:new-chat");
          }
        },
      },
      { type: "separator" },
      {
        label: "窗口始终置顶",
        type: "checkbox",
        checked: Boolean(desktopState.alwaysOnTop),
        click: (item) => {
          void applyPreferencesPatch({ alwaysOnTop: item.checked });
        },
      },
      {
        label: "关闭时最小化到托盘",
        type: "checkbox",
        checked: Boolean(desktopState.closeToTray),
        click: (item) => {
          void applyPreferencesPatch({ closeToTray: item.checked });
        },
      },
      {
        label: "开机自动启动",
        type: "checkbox",
        enabled: app.isPackaged,
        checked: Boolean(currentPreferencesPayload().launchAtLogin),
        click: (item) => {
          void applyPreferencesPatch({ launchAtLogin: item.checked });
        },
      },
      { type: "separator" },
      {
        label: "退出企好AI",
        click: () => {
          isQuitting = true;
          app.quit();
        },
      },
    ]);
    tray.setContextMenu(menu);
  };

  // Initialize Windows/OS System Tray
  try {
    const trayIcon = nativeImage.createFromPath(iconTrayPath);
    tray = new Tray(trayIcon);
    tray.setToolTip("企好AI");
    tray.on("click", () => showAndFocusWindow({ focusComposer: true }));
    tray.on("double-click", () => showAndFocusWindow({ focusComposer: true }));
    rebuildTrayMenu();
  } catch {
    tray = null;
  }

  syncGlobalShortcut();

  app.on("second-instance", () => {
    showAndFocusWindow({ focusComposer: true });
  });

  // Intercept close -> minimize to system tray when enabled.
  window.on("close", (event) => {
    if (isQuitting || !desktopState.closeToTray || !tray) return;
    event.preventDefault();
    window.hide();
    if (!notifiedTrayOnce && desktopState.notificationsEnabled && Notification.isSupported()) {
      notifiedTrayOnce = true;
      const shortcutText =
        desktopState.globalShortcutEnabled && shortcutRegistered
          ? `按 ${formatShortcutLabel(desktopState.globalShortcut)} 或点击右下角托盘图标随时呼出。`
          : "点击右下角托盘图标可随时恢复窗口。";
      try {
        new Notification({
          title: "企好AI 已在后台运行",
          body: shortcutText,
          icon: iconPngPath,
          silent: true,
        }).show();
      } catch {
        // Ignore notification failures.
      }
    }
  });

  const persistState = async () => {
    if (window.isDestroyed()) return;
    const maximized = window.isMaximized();
    const bounds = maximized ? window.getNormalBounds() : window.getBounds();
    desktopState = {
      ...desktopState,
      width: bounds.width,
      height: bounds.height,
      maximized,
    };
    await saveDesktopState(userDataDir, desktopState).catch(() => {});
  };
  let saveTimer = null;
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => void persistState(), 400);
  };
  window.on("resize", scheduleSave);
  window.on("maximize", scheduleSave);
  window.on("unmaximize", scheduleSave);

  // Clean Chinese native right-click context menu.
  contents.on("context-menu", (_event, params) => {
    const template = [];
    if (params.isEditable) {
      template.push(
        { label: "撤销", role: "undo", enabled: params.editFlags.canUndo },
        { label: "重做", role: "redo", enabled: params.editFlags.canRedo },
        { type: "separator" },
        { label: "剪切", role: "cut", enabled: params.editFlags.canCut },
        { label: "复制", role: "copy", enabled: params.editFlags.canCopy },
        { label: "粘贴", role: "paste", enabled: params.editFlags.canPaste },
        { type: "separator" },
        { label: "全选", role: "selectAll", enabled: params.editFlags.canSelectAll },
      );
    } else {
      if (params.selectionText?.trim()) {
        template.push({ label: "复制", role: "copy" });
      }
      if (params.linkURL && /^https?:/iu.test(params.linkURL)) {
        template.push({
          label: "复制链接地址",
          click: () => clipboard.writeText(params.linkURL),
        });
      }
      if (template.length > 0) {
        template.push({ type: "separator" });
      }
      template.push({
        label: "重新加载页面",
        click: () => {
          if (!contents.isDestroyed()) contents.reload();
        },
      });
    }
    if (template.length > 0 && !window.isDestroyed()) {
      Menu.buildFromTemplate(template).popup({ window });
    }
  });

  const allowPermission = (permission, address) =>
    permission === "clipboard-sanitized-write" && isTrusted(address);
  webSession.setPermissionCheckHandler((_contents, permission, origin) =>
    allowPermission(permission, origin),
  );
  webSession.setPermissionRequestHandler((_contents, permission, respond, details) => {
    respond(allowPermission(permission, details.requestingUrl));
  });
  protectNavigation(contents, chatUrl.origin, (candidate) =>
    Boolean(activeOfflineUrl && candidate === activeOfflineUrl),
  );

  // Authorized folders, active session leases, undo history, watcher, and pending approvals.
  const authorizedRoots = new Set();
  const leases = new Map();
  const pendingApprovals = new Map();
  const undoHistory = new Map();
  let activeWatch = null;

  function closeActiveWatch() {
    if (!activeWatch) return;
    clearTimeout(activeWatch.timer);
    try {
      activeWatch.watcher.close();
    } catch {
      // Ignore watcher close errors.
    }
    activeWatch = null;
  }

  function notifyDirChanged(root, relativePath = ".") {
    if (!contents.isDestroyed()) {
      contents.send("eap:dir-changed", { root, relativePath });
    }
  }

  function recordUndoSnapshot(root, snapshot) {
    if (!snapshot) return;
    const undoId = randomUUID();
    undoHistory.set(undoId, {
      undoId,
      root,
      path: snapshot.path,
      newPath: snapshot.newPath ?? null,
      action: snapshot.action,
      createdAt: Date.now(),
      undone: false,
      snapshot,
    });
    if (undoHistory.size > 50) {
      const oldest = undoHistory.keys().next().value;
      if (oldest) undoHistory.delete(oldest);
    }
  }

  function handle(channel, action) {
    ipcMain.handle(channel, async (event, ...args) => {
      if (
        event.sender !== contents ||
        event.senderFrame !== contents.mainFrame ||
        !isTrusted(event.senderFrame.url)
      ) {
        throw new Error("无效的桌面请求来源。");
      }
      return action(...args);
    });
  }

  function showNativeNotification({ title, body, sessionId, force = false }) {
    if (!desktopState.notificationsEnabled || !Notification.isSupported()) return { shown: false };
    if (!force && !window.isDestroyed() && window.isVisible() && window.isFocused()) {
      return { shown: false };
    }
    const safeTitle = String(title || "企好AI").slice(0, 80);
    const safeBody = String(body || "").slice(0, 180);
    try {
      const toast = new Notification({
        title: safeTitle,
        body: safeBody,
        icon: iconPngPath,
      });
      toast.on("click", () => {
        showAndFocusWindow();
        if (
          typeof sessionId === "string" &&
          UUID_RE.test(sessionId) &&
          !contents.isDestroyed() &&
          isTrusted(contents.getURL())
        ) {
          contents.send("eap:open-session", { sessionId });
        }
      });
      toast.show();
      return { shown: true };
    } catch {
      return { shown: false };
    }
  }

  async function workspaceApi(path, payload, timeoutMs = 10_000) {
    const response = await webSession.fetch(`${chatUrl.origin}/api/v1/desktop-workspaces${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify(payload),
    });
    if (!response.ok) {
      throw new Error(`工作区服务返回 ${response.status}`);
    }
    return response.status === 204 ? null : response.json();
  }

  function dismissSessionApprovals(sessionId, reason = "released") {
    for (const [approvalId, pending] of pendingApprovals.entries()) {
      if (pending.sessionId !== sessionId) continue;
      pendingApprovals.delete(approvalId);
      if (pending.heartbeat) clearInterval(pending.heartbeat);
      pending.resolve({ approved: false });
      if (!contents.isDestroyed()) {
        contents.send("eap:approval-dismissed", { approvalId, reason });
      }
    }
  }

  async function releaseLease(sessionId) {
    dismissSessionApprovals(sessionId, "released");
    const lease = leases.get(sessionId);
    if (!lease) return;
    leases.delete(sessionId);
    lease.stopped = true;
    clearTimeout(lease.timer);
    await workspaceApi(`/${lease.id}/release`, { secret: lease.secret }).catch(() => undefined);
  }

  async function clearAllLeases() {
    const activeSessions = [...leases.keys()];
    authorizedRoots.clear();
    await Promise.all(activeSessions.map((id) => releaseLease(id)));
  }

  function requireAuthorizedRoot(rootPath) {
    if (typeof rootPath !== "string" || !authorizedRoots.has(rootPath)) {
      throw new Error("请先在桌面端选择该本地工作区文件夹。");
    }
    return rootPath;
  }

  function requestInChatApproval(lease, task, details) {
    return new Promise((resolve) => {
      const approvalId = randomUUID();
      const heartbeat = setInterval(() => {
        if (lease.stopped || contents.isDestroyed()) {
          dismissSessionApprovals(lease.sessionId, "stopped");
          return;
        }
        void workspaceApi(`/${lease.id}/tasks/${task.task_id}/validate`, {
          secret: lease.secret,
        }).catch(() => {
          const entry = pendingApprovals.get(approvalId);
          if (!entry) return;
          pendingApprovals.delete(approvalId);
          clearInterval(entry.heartbeat);
          entry.resolve({ approved: false });
          if (!contents.isDestroyed()) {
            contents.send("eap:approval-dismissed", { approvalId, reason: "expired" });
          }
        });
      }, 12_000);

      pendingApprovals.set(approvalId, {
        sessionId: lease.sessionId,
        lease,
        heartbeat,
        resolve,
      });

      if (!window.isDestroyed() && (!window.isFocused() || !window.isVisible())) {
        window.flashFrame(true);
        showNativeNotification({
          title: "企好AI · 等待你的操作确认",
          body: `即将操作本地文件：${details.path || "工作区文件"}`,
          sessionId: lease.sessionId,
        });
      }
      contents.send("eap:approval-request", {
        approvalId,
        sessionId: lease.sessionId,
        runId: task.run_id,
        taskId: task.task_id,
        operation: details.operation,
        path: details.path,
        newPath: details.newPath ?? null,
        exists: Boolean(details.exists),
        diff: details.diff ?? null,
        query: details.query ?? null,
        mode: lease.mode,
      });
    });
  }

  async function claimLoop(lease) {
    const alive = () =>
      !lease.stopped && leases.get(lease.sessionId) === lease && !contents.isDestroyed();
    if (!alive()) return;
    try {
      const task = await workspaceApi(
        `/${lease.id}/claim`,
        { secret: lease.secret, wait_seconds: 15 },
        25_000,
      );
      if (task && alive()) {
        let payload;
        try {
          const outcome = await performFileTask(
            lease.root,
            lease.mode,
            task,
            async (details) => {
              const decision = await requestInChatApproval(lease, task, details);
              if (decision?.switchMode && PERMISSION_MODES.has(decision.switchMode)) {
                lease.mode = decision.switchMode;
              }
              return decision;
            },
            {
              alive,
              validate: () =>
                workspaceApi(`/${lease.id}/tasks/${task.task_id}/validate`, {
                  secret: lease.secret,
                }),
              nativeImageApi: nativeImage,
            },
          );
          if (outcome.undoSnapshot) {
            recordUndoSnapshot(lease.root, outcome.undoSnapshot);
            notifyDirChanged(lease.root, ".");
          }
          payload = {
            success: true,
            text: outcome.text,
            ...(outcome.image_data_url ? { image_data_url: outcome.image_data_url } : {}),
            ...(outcome.change ? { change: outcome.change } : {}),
          };
        } catch (error) {
          payload = {
            success: false,
            text: error instanceof Error && !error.code ? error.message : "本地文件操作失败。",
          };
        }
        if (alive()) {
          await workspaceApi(`/${lease.id}/tasks/${task.task_id}`, {
            secret: lease.secret,
            ...payload,
          }).catch(() => undefined);
        }
      }
      lease.failures = 0;
    } catch {
      lease.failures += 1;
      if (lease.failures >= 4 && alive()) {
        void releaseLease(lease.sessionId);
        return;
      }
    }
    if (alive()) {
      const delay = lease.failures > 0 ? 1500 : 80;
      lease.timer = setTimeout(() => void claimLoop(lease), delay);
    }
  }

  handle("eap:get-preferences", async () => currentPreferencesPayload());

  handle("eap:update-preferences", async (patch) => applyPreferencesPatch(patch));

  handle("eap:set-theme-overlay", async (theme) => {
    const normalized = theme === "dark" ? "dark" : "light";
    if (!window.isDestroyed()) {
      window.setBackgroundColor(normalized === "dark" ? "#111113" : "#f5f6f8");
      if (isWin && typeof window.setTitleBarOverlay === "function") {
        try {
          window.setTitleBarOverlay(titleBarOverlayOptions(normalized));
        } catch {
          // Ignore on platforms without titleBarOverlay support.
        }
      }
    }
    if (desktopState.theme !== normalized) {
      desktopState = { ...desktopState, theme: normalized };
      await saveDesktopState(userDataDir, desktopState).catch(() => {});
    }
    return { ok: true, theme: normalized };
  });

  handle("eap:set-progress-bar", async (progress) => {
    if (window.isDestroyed()) return { ok: false };
    const value = typeof progress === "number" && Number.isFinite(progress) ? progress : -1;
    try {
      if (value < 0) {
        window.setProgressBar(-1);
      } else if (value >= 2) {
        window.setProgressBar(2, { mode: "indeterminate" });
      } else {
        window.setProgressBar(Math.min(1, Math.max(0, value)));
      }
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  handle("eap:notify", async (payload) => showNativeNotification(payload ?? {}));

  handle("eap:choose-folder", async () => {
    const choice = await dialog.showOpenDialog(window, {
      properties: ["openDirectory"],
      title: "选择本地工作区文件夹",
    });
    if (choice.canceled || !choice.filePaths[0]) return null;
    const root = await normalizeDirectory(choice.filePaths[0]);
    authorizedRoots.add(root);
    desktopState = {
      ...desktopState,
      recentFolders: rememberFolder(desktopState.recentFolders, root),
    };
    await saveDesktopState(userDataDir, desktopState).catch(() => {});
    return { path: root, name: basename(root) };
  });

  handle("eap:recent-folders", async () => {
    const items = [];
    for (const folder of desktopState.recentFolders) {
      let exists;
      try {
        const info = await stat(folder);
        exists = info.isDirectory();
      } catch {
        exists = false;
      }
      items.push({ path: folder, name: basename(folder), exists });
    }
    return items;
  });

  handle("eap:activate-folder", async (dirPath) => {
    if (typeof dirPath !== "string" || !dirPath.trim()) {
      throw new Error("无效的工作区路径。");
    }
    const inRecent = desktopState.recentFolders.some((item) =>
      process.platform === "win32"
        ? item.toLowerCase() === dirPath.toLowerCase()
        : item === dirPath,
    );
    if (!authorizedRoots.has(dirPath) && !inRecent) {
      throw new Error("请通过文件夹选择器授权该目录。");
    }
    const root = await normalizeDirectory(dirPath);
    authorizedRoots.add(root);
    desktopState = {
      ...desktopState,
      recentFolders: rememberFolder(desktopState.recentFolders, root),
    };
    await saveDesktopState(userDataDir, desktopState).catch(() => {});
    return { path: root, name: basename(root) };
  });

  handle("eap:workspace-lease", async (dirPath, mode, sessionId) => {
    const root = requireAuthorizedRoot(dirPath);
    if (!PERMISSION_MODES.has(mode) || typeof sessionId !== "string" || !UUID_RE.test(sessionId)) {
      throw new Error("工作区授权参数无效。");
    }
    const rules = await readWorkspaceProjectRules(root).catch(() => null);
    const existing = leases.get(sessionId);
    if (existing && existing.root === root && !existing.stopped) {
      existing.mode = mode;
      await workspaceApi(`/${existing.id}/rules`, {
        secret: existing.secret,
        project_rules: rules?.content ?? null,
        project_rules_filename: rules?.filename ?? null,
      }).catch(() => undefined);
      return {
        workspaceId: existing.id,
        root,
        name: basename(root),
        mode,
        projectRules: rules,
      };
    }
    await releaseLease(sessionId);
    const lease = {
      id: randomUUID(),
      secret: randomBytes(32).toString("base64url"),
      root,
      mode,
      sessionId,
      failures: 0,
      stopped: false,
      timer: null,
    };
    await workspaceApi("", {
      workspace_id: lease.id,
      session_id: sessionId,
      secret: lease.secret,
      ...(rules ? { project_rules: rules.content, project_rules_filename: rules.filename } : {}),
    });
    leases.set(sessionId, lease);
    void claimLoop(lease);
    return { workspaceId: lease.id, root, name: basename(root), mode, projectRules: rules };
  });

  handle("eap:read-project-rules", async (rootPath) => {
    const root = requireAuthorizedRoot(rootPath);
    return readWorkspaceProjectRules(root);
  });

  handle("eap:workspace-mode", async (sessionId, mode) => {
    if (!PERMISSION_MODES.has(mode)) throw new Error("无效的权限档位。");
    const lease = leases.get(sessionId);
    if (lease) lease.mode = mode;
    return { ok: true, mode };
  });

  handle("eap:workspace-release", async (sessionId) => {
    if (typeof sessionId === "string") await releaseLease(sessionId);
  });

  handle("eap:workspace-clear", clearAllLeases);

  handle("eap:approval-respond", async (approvalId, decision) => {
    const entry = pendingApprovals.get(approvalId);
    if (!entry) return { resolved: false };
    pendingApprovals.delete(approvalId);
    if (entry.heartbeat) clearInterval(entry.heartbeat);
    entry.resolve({
      approved: Boolean(decision?.approved),
      switchMode:
        typeof decision?.switchMode === "string" && PERMISSION_MODES.has(decision.switchMode)
          ? decision.switchMode
          : undefined,
    });
    return { resolved: true };
  });

  function requestArtifactSaveApproval({ sessionId, artifactId, targetPath, mode, bytes }) {
    return new Promise((resolve) => {
      if (contents.isDestroyed()) {
        resolve({ approved: false });
        return;
      }
      const approvalId = randomUUID();
      pendingApprovals.set(approvalId, {
        sessionId: sessionId || "",
        lease: null,
        heartbeat: null,
        resolve,
      });
      if (!window.isDestroyed() && (!window.isFocused() || !window.isVisible())) {
        window.flashFrame(true);
        showNativeNotification({
          title: "企好AI · 办公文档待保存",
          body: `点击确认将文档保存至：${targetPath}`,
          sessionId: sessionId || undefined,
        });
      }
      contents.send("eap:approval-request", {
        approvalId,
        sessionId: sessionId || "",
        runId: "",
        taskId: artifactId || approvalId,
        operation: "save_artifact",
        path: targetPath,
        newPath: null,
        exists: false,
        diff: null,
        query: null,
        artifactBytes: typeof bytes === "number" ? bytes : undefined,
        mode,
      });
    });
  }

  handle("eap:save-artifact", async (params) => {
    const {
      rootPath,
      downloadUrl,
      filename,
      sessionId = "",
      artifactId = "",
      mode = "guarded",
      bytes,
      auto = false,
    } = params ?? {};
    const root = requireAuthorizedRoot(rootPath);
    const parsedUrl = URL.parse(String(downloadUrl ?? ""), chatUrl.origin);
    if (
      !parsedUrl ||
      parsedUrl.origin !== chatUrl.origin ||
      !ARTIFACT_DOWNLOAD_PATH_RE.test(parsedUrl.pathname)
    ) {
      throw new Error("办公文档下载地址无效或不在当前服务域内。");
    }
    const lease = typeof sessionId === "string" ? leases.get(sessionId) : undefined;
    const effectiveMode = lease?.mode ?? (PERMISSION_MODES.has(mode) ? mode : "guarded");
    const safeName = sanitizeArtifactFilename(filename);
    const previewPath = await pickAvailableRelativePath(root, safeName);

    let switchMode;
    if (auto && effectiveMode !== "allow") {
      const decision = await requestArtifactSaveApproval({
        sessionId,
        artifactId,
        targetPath: previewPath,
        mode: effectiveMode,
        bytes,
      });
      if (!decision?.approved) {
        return { saved: false, declined: true };
      }
      if (decision.switchMode && PERMISSION_MODES.has(decision.switchMode)) {
        switchMode = decision.switchMode;
        if (lease) lease.mode = switchMode;
      }
    }

    const response = await webSession.fetch(parsedUrl.href, {
      method: "GET",
      credentials: "include",
      redirect: "error",
      signal: AbortSignal.timeout(60_000),
    });
    if (!response.ok) {
      throw new Error(`下载办公文档失败（HTTP ${response.status}）。`);
    }
    const declaredLength = Number(response.headers.get("content-length") ?? "0");
    if (Number.isFinite(declaredLength) && declaredLength > MAX_ARTIFACT_BYTES) {
      throw new Error("办公文档体积超过 50 MB 限制。");
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const result = await saveBinaryToWorkspace(root, safeName, buffer);
    notifyDirChanged(root, ".");
    return {
      saved: true,
      relativePath: result.relativePath,
      bytes: result.bytes,
      ...(switchMode ? { switchMode } : {}),
    };
  });

  handle("eap:app-info", async () => ({
    name: "企好AI",
    version: String(manifest.version ?? "0.3.0"),
  }));

  handle("eap:open-external", async (rawUrl) => {
    if (typeof rawUrl !== "string") throw new Error("无效的外部链接。");
    const parsed = URL.parse(rawUrl.trim());
    if (!parsed || !["http:", "https:"].includes(parsed.protocol)) {
      throw new Error("仅支持打开 http 或 https 链接。");
    }
    await shell.openExternal(parsed.href);
    return { ok: true };
  });

  handle("eap:undo-list", async (rootPath) => {
    const root = requireAuthorizedRoot(rootPath);
    const items = [];
    for (const entry of undoHistory.values()) {
      if (entry.root !== root) continue;
      items.push({
        undoId: entry.undoId,
        path: entry.path,
        newPath: entry.newPath,
        action: entry.action,
        createdAt: entry.createdAt,
        undone: entry.undone,
      });
    }
    return items.reverse();
  });

  handle("eap:undo-apply", async (rootPath, undoId) => {
    const root = requireAuthorizedRoot(rootPath);
    const entry = typeof undoId === "string" ? undoHistory.get(undoId) : undefined;
    if (!entry || entry.root !== root) {
      throw new Error("未找到可撤销的本地快照，可能已过期或来自之前的客户端会话。");
    }
    if (entry.undone) {
      return { ok: true, message: "本次修改此前已撤销。" };
    }
    const result = await undoWorkspaceChange(root, entry.snapshot);
    entry.undone = true;
    notifyDirChanged(root, ".");
    return result;
  });

  handle("eap:fs-watch", async (rootPath, relPath = ".") => {
    const root = requireAuthorizedRoot(rootPath);
    const target = await inspect(root, relPath);
    closeActiveWatch();
    if (!target.stat?.isDirectory()) return { ok: false };
    try {
      let debounceTimer = null;
      const watcher = fsWatch(target.path, () => {
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => notifyDirChanged(root, target.relativePath), 250);
        if (activeWatch) activeWatch.timer = debounceTimer;
      });
      watcher.on("error", () => closeActiveWatch());
      activeWatch = { watcher, root, relativePath: target.relativePath, timer: debounceTimer };
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  handle("eap:fs-unwatch", async () => {
    closeActiveWatch();
    return { ok: true };
  });

  handle("eap:fs-resolve-drop", async (rootPath, rawFilePath) => {
    const root = requireAuthorizedRoot(rootPath);
    if (typeof rawFilePath !== "string" || !rawFilePath.trim()) {
      throw new Error("无法识别拖入的文件路径。");
    }
    let resolved;
    try {
      resolved = await realpath(rawFilePath);
    } catch {
      throw new Error("拖入的文件不存在或无权访问。");
    }
    let rel;
    try {
      rel = checkedRelative(root, resolved);
      if (rel === ".") throw new Error("请拖入文件夹内的具体文件。");
      safeSegments(rel);
      await inspect(root, rel);
    } catch {
      throw new Error("请拖入当前已授权工作区文件夹内的文件。");
    }
    return { relativePath: rel };
  });

  // Direct local file exploration & preview for Right-Side Workspace Panel.
  handle("eap:fs-list", async (rootPath, relPath = ".") => {
    const root = requireAuthorizedRoot(rootPath);
    return listDirectory(root, relPath);
  });

  handle("eap:fs-preview", async (rootPath, relPath) => {
    const root = requireAuthorizedRoot(rootPath);
    return readLocalPreview(root, relPath);
  });

  handle("eap:fs-reveal", async (rootPath, relPath) => {
    const root = requireAuthorizedRoot(rootPath);
    const full = await readRawFilePath(root, relPath);
    shell.showItemInFolder(full);
    return { ok: true };
  });

  handle("eap:fs-open", async (rootPath, relPath) => {
    const root = requireAuthorizedRoot(rootPath);
    const full = await readRawFilePath(root, relPath);
    const err = await shell.openPath(full);
    if (err) throw new Error(err);
    return { ok: true };
  });

  window.on("closed", () => {
    clearTimeout(saveTimer);
    closeActiveWatch();
    void clearAllLeases();
  });

  try {
    await window.loadURL(chatUrl.href);
  } catch {
    if (!window.isDestroyed()) {
      activeOfflineUrl = buildOfflineFallbackUrl(chatUrl, desktopState.theme === "dark");
      await window.loadURL(activeOfflineUrl).catch(() => {});
      if (!window.isVisible()) window.show();
    }
  }
}

app.on("window-all-closed", () => {
  if (!isQuitting && tray) return;
  void shutdownPdfEngine().finally(() => app.quit());
});

if (gotLock) {
  void app
    .whenReady()
    .then(start)
    .catch((error) => {
      dialog.showErrorBox("无法启动企好AI", error.message);
      app.quit();
    });
}
