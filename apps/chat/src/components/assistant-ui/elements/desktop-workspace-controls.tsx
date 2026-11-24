"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ArrowUpCircleIcon,
  CheckIcon,
  ChevronDownIcon,
  CloudIcon,
  DownloadIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  LaptopIcon,
  ShieldCheckIcon,
  XIcon,
} from "lucide-react";
import { Button } from "../../ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "../../ui/popover";
import { cn } from "@/lib/utils";
import { errorText, type GeneratedArtifact } from "../../../api";
import {
  DEFAULT_PERMISSION_MODE,
  PERMISSION_TIERS,
  getDesktopBridge,
  loadSessionWorkspace,
  saveSessionWorkspace,
  type DesktopApprovalRequest,
  type DesktopFolder,
  type DesktopPermissionMode,
  type DesktopProjectRules,
  type DesktopRecentFolder,
  type ExecutionMode,
} from "../../../lib/desktop-bridge";
import { useAuiState } from "@assistant-ui/react";
import { WebDesktopDownloadHint } from "@/components/desktop-download-popover";
import { resolveDesktopDownloadUrl } from "@/lib/desktop-download";
import {
  evaluateDesktopUpdate,
  fetchDesktopRelease,
  type DesktopUpdateStatus,
} from "../../../lib/desktop-update";

export type DesktopUpdateState = {
  checking: boolean;
  error: string;
  status: DesktopUpdateStatus | null;
  dismissed: boolean;
};

export type ArtifactSyncRecord = {
  status: "saving" | "saved" | "declined" | "error";
  relativePath?: string | undefined;
  error?: string | undefined;
};

export type DesktopWorkspaceState = {
  isDesktop: boolean;
  mode: ExecutionMode;
  folder: DesktopFolder | null;
  recentFolders: readonly DesktopRecentFolder[];
  permissionMode: DesktopPermissionMode;
  pendingApproval: DesktopApprovalRequest | null;
  notice: string;
  localWorkspaceAvailable: boolean;
  disabled: boolean;
  localFilesRevision: number;
  projectRules: DesktopProjectRules | null;
  appVersion: string | null;
  updateState: DesktopUpdateState;
  checkForUpdates: () => Promise<void>;
  dismissUpdateBanner: () => void;
  openDownloadUrl: (url: string) => Promise<void>;
  setMode: (next: ExecutionMode) => Promise<void>;
  chooseFolder: () => Promise<DesktopFolder | null>;
  selectRecentFolder: (folder: DesktopRecentFolder) => Promise<void>;
  setPermissionMode: (next: DesktopPermissionMode) => Promise<void>;
  prepareWorkspaceForRun: (targetSessionId: string) => Promise<string | undefined>;
  respondApproval: (approved: boolean, switchMode?: DesktopPermissionMode) => Promise<void>;
  getArtifactSyncState: (artifactId: string) => ArtifactSyncRecord | undefined;
  saveArtifactToLocal: (artifact: GeneratedArtifact, options?: { auto?: boolean }) => Promise<void>;
  notifyLocalFilesChanged: () => void;
  reportNotice: (text: string) => void;
  releaseSession: (targetSessionId: string) => Promise<void>;
  clearAll: () => Promise<void>;
};

const DesktopWorkspaceContext = createContext<DesktopWorkspaceState | null>(null);

export function DesktopWorkspaceProvider({
  sessionId,
  localWorkspaceAvailable,
  disabled,
  children,
}: {
  sessionId: string | null;
  localWorkspaceAvailable: boolean;
  disabled: boolean;
  children: ReactNode;
}) {
  const bridge = useMemo(() => getDesktopBridge(), []);
  const isDesktop = bridge !== null;

  const initialSaved = useMemo(
    () => (bridge && sessionId ? loadSessionWorkspace(sessionId) : null),
    // Initial mount hydration per session key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [mode, setModeState] = useState<ExecutionMode>(initialSaved?.mode ?? "cloud");
  const [folder, setFolder] = useState<DesktopFolder | null>(null);
  const [recentFolders, setRecentFolders] = useState<DesktopRecentFolder[]>([]);
  const [permissionMode, setPermissionModeState] = useState<DesktopPermissionMode>(
    initialSaved?.permissionMode ?? DEFAULT_PERMISSION_MODE,
  );
  const [pendingApproval, setPendingApproval] = useState<DesktopApprovalRequest | null>(null);
  const [notice, setNotice] = useState("");
  const [localFilesRevision, setLocalFilesRevision] = useState(0);
  const [loadedRules, setLoadedRules] = useState<{
    folderPath: string;
    rules: DesktopProjectRules | null;
  } | null>(null);
  const [appVersion, setAppVersion] = useState<string | null>(null);
  const [updateState, setUpdateState] = useState<DesktopUpdateState>({
    checking: false,
    error: "",
    status: null,
    dismissed: false,
  });
  const [artifactSync, setArtifactSync] = useState<Record<string, ArtifactSyncRecord>>({});
  const currentSessionRef = useRef<string | null>(sessionId);
  const autoAttemptedRef = useRef<Set<string>>(new Set());
  const inFlightArtifactRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    currentSessionRef.current = sessionId;
  }, [sessionId]);

  const refreshRecents = useCallback(async () => {
    if (!bridge) return;
    try {
      const list = await bridge.recentDirectories();
      setRecentFolders(list);
    } catch {
      // Ignore recent folder lookup failures.
    }
  }, [bridge]);

  // Hydrate recent folders & reactivate saved folder for this session.
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void bridge
      .recentDirectories()
      .then((list) => {
        if (!cancelled) setRecentFolders(list);
      })
      .catch(() => {});
    const saved = sessionId ? loadSessionWorkspace(sessionId) : null;
    if (saved?.mode === "local" && saved.folderPath) {
      void bridge
        .activateDirectory(saved.folderPath)
        .then((activated) => {
          if (cancelled) return;
          setFolder(activated);
          setModeState("local");
          setPermissionModeState(saved.permissionMode);
          setNotice("");
        })
        .catch(() => {
          if (cancelled) return;
          setModeState("local");
          setFolder(null);
          setNotice("原本地目录已移动或不可用，请重新选择文件夹。");
        });
    }
    return () => {
      cancelled = true;
    };
  }, [bridge, sessionId]);

  // Read-only refresh of workspace-root AGENTS.md when folder or local files change.
  useEffect(() => {
    if (!bridge || mode !== "local" || !folder || !bridge.readProjectRules) {
      return;
    }
    const targetPath = folder.path;
    let cancelled = false;
    void bridge
      .readProjectRules(targetPath)
      .then((rules) => {
        if (!cancelled) setLoadedRules({ folderPath: targetPath, rules: rules ?? null });
      })
      .catch(() => {
        if (!cancelled) setLoadedRules({ folderPath: targetPath, rules: null });
      });
    return () => {
      cancelled = true;
    };
  }, [bridge, mode, folder, localFilesRevision]);
  const projectRules =
    mode === "local" && folder && loadedRules?.folderPath === folder.path
      ? loadedRules.rules
      : null;

  // Subscribe to Electron main-process approval requests, dismissals, and directory changes.
  useEffect(() => {
    if (!bridge) return;
    const unsubRequest = bridge.onApprovalRequest((request) => {
      if (!currentSessionRef.current || request.sessionId === currentSessionRef.current) {
        setPendingApproval(request);
      }
    });
    const unsubDismiss = bridge.onApprovalDismissed(({ approvalId }) => {
      setPendingApproval((current) => (current?.approvalId === approvalId ? null : current));
    });
    const unsubDir = bridge.onDirChanged?.(() => {
      setLocalFilesRevision((value) => value + 1);
    });
    return () => {
      unsubRequest();
      unsubDismiss();
      unsubDir?.();
    };
  }, [bridge]);

  const persistCurrent = useCallback(
    (
      targetSessionId: string | null,
      nextMode: ExecutionMode,
      nextFolder: DesktopFolder | null,
      nextPerm: DesktopPermissionMode,
    ) => {
      if (!targetSessionId) return;
      saveSessionWorkspace(targetSessionId, {
        mode: nextMode,
        folderPath: nextFolder?.path,
        folderName: nextFolder?.name,
        permissionMode: nextPerm,
      });
    },
    [],
  );

  const chooseFolder = useCallback(async (): Promise<DesktopFolder | null> => {
    if (!bridge) return null;
    setNotice("");
    try {
      const picked = await bridge.selectDirectory();
      if (!picked) return null;
      setFolder(picked);
      setModeState("local");
      persistCurrent(currentSessionRef.current, "local", picked, permissionMode);
      void refreshRecents();
      return picked;
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "选择文件夹失败。");
      return null;
    }
  }, [bridge, permissionMode, persistCurrent, refreshRecents]);

  const selectRecentFolder = useCallback(
    async (item: DesktopRecentFolder) => {
      if (!bridge) return;
      setNotice("");
      try {
        const activated = await bridge.activateDirectory(item.path);
        setFolder(activated);
        setModeState("local");
        persistCurrent(currentSessionRef.current, "local", activated, permissionMode);
        void refreshRecents();
      } catch (error) {
        setNotice(error instanceof Error ? error.message : "目录不可用，请重新选择。");
      }
    },
    [bridge, permissionMode, persistCurrent, refreshRecents],
  );

  const setMode = useCallback(
    async (next: ExecutionMode) => {
      setNotice("");
      if (next === "cloud") {
        setModeState("cloud");
        setPendingApproval(null);
        persistCurrent(currentSessionRef.current, "cloud", folder, permissionMode);
        if (bridge && currentSessionRef.current) {
          await bridge.release(currentSessionRef.current).catch(() => undefined);
        }
        return;
      }
      if (!localWorkspaceAvailable) {
        setNotice("当前 Agent 未在后台绑定「本地工作区」工具，请联系管理员配置。");
        return;
      }
      setModeState("local");
      if (!folder) {
        const picked = await chooseFolder();
        if (!picked) {
          setModeState("cloud");
          return;
        }
      } else {
        persistCurrent(currentSessionRef.current, "local", folder, permissionMode);
      }
    },
    [bridge, chooseFolder, folder, localWorkspaceAvailable, permissionMode, persistCurrent],
  );

  const setPermissionMode = useCallback(
    async (next: DesktopPermissionMode) => {
      setPermissionModeState(next);
      persistCurrent(currentSessionRef.current, mode, folder, next);
      if (bridge && currentSessionRef.current) {
        await bridge.updateMode(currentSessionRef.current, next).catch(() => undefined);
      }
    },
    [bridge, folder, mode, persistCurrent],
  );

  const prepareWorkspaceForRun = useCallback(
    async (targetSessionId: string): Promise<string | undefined> => {
      if (!bridge || mode !== "local") return undefined;
      if (!localWorkspaceAvailable) {
        throw new Error("当前 Agent 未绑定本地工作区工具，请切回云端模式或更换 Agent。");
      }
      let activeFolder = folder;
      if (!activeFolder) {
        activeFolder = await chooseFolder();
        if (!activeFolder) throw new Error("请先选择一个本地工作区文件夹。");
      }
      persistCurrent(targetSessionId, "local", activeFolder, permissionMode);
      const lease = await bridge.lease(activeFolder.path, permissionMode, targetSessionId);
      if (lease.projectRules !== undefined) {
        setLoadedRules({ folderPath: activeFolder.path, rules: lease.projectRules ?? null });
      }
      return lease.workspaceId;
    },
    [bridge, chooseFolder, folder, localWorkspaceAvailable, mode, permissionMode, persistCurrent],
  );

  const respondApproval = useCallback(
    async (approved: boolean, switchMode?: DesktopPermissionMode) => {
      if (!bridge || !pendingApproval) return;
      const target = pendingApproval;
      setPendingApproval(null);
      if (switchMode) {
        setPermissionModeState(switchMode);
        persistCurrent(target.sessionId, "local", folder, switchMode);
      }
      await bridge.respondApproval(target.approvalId, { approved, switchMode });
    },
    [bridge, folder, pendingApproval, persistCurrent],
  );

  const getArtifactSyncState = useCallback(
    (artifactId: string): ArtifactSyncRecord | undefined => {
      if (!folder) return undefined;
      return artifactSync[`${artifactId}:${folder.path}`];
    },
    [artifactSync, folder],
  );

  const notifyLocalFilesChanged = useCallback(() => {
    setLocalFilesRevision((value) => value + 1);
  }, []);

  const reportNotice = useCallback((text: string) => {
    setNotice(text);
  }, []);

  const saveArtifactToLocal = useCallback(
    async (artifact: GeneratedArtifact, options?: { auto?: boolean }) => {
      if (!bridge || mode !== "local" || !folder) return;
      const key = `${artifact.id}:${folder.path}`;
      const isAuto = Boolean(options?.auto);
      if (!bridge.saveArtifactToWorkspace) {
        if (!isAuto) {
          setArtifactSync((prev) => ({
            ...prev,
            [key]: {
              status: "error",
              error: "当前运行的桌面端版本较旧，请完全退出并启动新版「企好AI」客户端后再试。",
            },
          }));
        }
        return;
      }
      if (isAuto) {
        if (autoAttemptedRef.current.has(key)) return;
        autoAttemptedRef.current.add(key);
      }
      if (inFlightArtifactRef.current.has(key)) return;
      inFlightArtifactRef.current.add(key);
      setArtifactSync((prev) => ({ ...prev, [key]: { status: "saving" } }));
      try {
        const result = await bridge.saveArtifactToWorkspace({
          rootPath: folder.path,
          downloadUrl: new URL(artifact.download_url, window.location.origin).href,
          filename: artifact.filename,
          sessionId: currentSessionRef.current ?? "",
          artifactId: artifact.id,
          mode: permissionMode,
          bytes: artifact.bytes,
          auto: isAuto,
        });
        if (result.switchMode) {
          setPermissionModeState(result.switchMode);
          persistCurrent(currentSessionRef.current, "local", folder, result.switchMode);
        }
        if (result.saved) {
          setArtifactSync((prev) => ({
            ...prev,
            [key]: { status: "saved", relativePath: result.relativePath ?? artifact.filename },
          }));
          setLocalFilesRevision((value) => value + 1);
        } else if (result.declined) {
          setArtifactSync((prev) => ({ ...prev, [key]: { status: "declined" } }));
        } else {
          setArtifactSync((prev) => ({
            ...prev,
            [key]: { status: "error", error: "未能保存到本地工作区，请重试。" },
          }));
        }
      } catch (error) {
        setArtifactSync((prev) => ({
          ...prev,
          [key]: {
            status: "error",
            error: error instanceof Error ? error.message : "保存到本地工作区失败。",
          },
        }));
      } finally {
        inFlightArtifactRef.current.delete(key);
      }
    },
    [bridge, folder, mode, permissionMode, persistCurrent],
  );

  const releaseSession = useCallback(
    async (targetSessionId: string) => {
      if (!bridge) return;
      await bridge.release(targetSessionId).catch(() => undefined);
    },
    [bridge],
  );

  const checkForUpdates = useCallback(async () => {
    if (!bridge) return;
    setUpdateState((prev) => ({ ...prev, checking: true, error: "" }));
    try {
      const info = await bridge.getAppInfo?.().catch(() => null);
      const currentVersion = info?.version?.trim() || appVersion || "0.1.0";
      setAppVersion(currentVersion);
      const release = await fetchDesktopRelease();
      const status = evaluateDesktopUpdate(currentVersion, release);
      setUpdateState((prev) => ({
        checking: false,
        error: "",
        status,
        dismissed: status.hasUpdate ? prev.dismissed : false,
      }));
    } catch (failure) {
      setUpdateState((prev) => ({
        ...prev,
        checking: false,
        error: errorText(failure),
      }));
    }
  }, [appVersion, bridge]);

  const dismissUpdateBanner = useCallback(() => {
    setUpdateState((prev) => ({ ...prev, dismissed: true }));
  }, []);

  const openDownloadUrl = useCallback(
    async (url: string) => {
      const resolved = resolveDesktopDownloadUrl(url) ?? url;
      if (bridge?.openExternalUrl) {
        await bridge.openExternalUrl(resolved);
        return;
      }
      window.open(resolved, "_blank", "noopener,noreferrer");
    },
    [bridge],
  );

  // Silent once-per-mount version check on Desktop startup.
  useEffect(() => {
    if (!bridge) return;
    let cancelled = false;
    void (async () => {
      const info = await bridge.getAppInfo?.().catch(() => null);
      const currentVersion = info?.version?.trim() || "0.1.0";
      if (cancelled) return;
      setAppVersion(currentVersion);
      try {
        const release = await fetchDesktopRelease();
        if (cancelled) return;
        setUpdateState((prev) => ({
          ...prev,
          checking: false,
          error: "",
          status: evaluateDesktopUpdate(currentVersion, release),
        }));
      } catch {
        // Stay completely silent on startup if offline or endpoint unavailable.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bridge]);

  const clearAll = useCallback(async () => {
    setPendingApproval(null);
    if (!bridge) return;
    await bridge.clear().catch(() => undefined);
  }, [bridge]);

  const value = useMemo<DesktopWorkspaceState>(
    () => ({
      isDesktop,
      mode,
      folder,
      recentFolders,
      permissionMode,
      pendingApproval,
      notice,
      localWorkspaceAvailable,
      disabled,
      localFilesRevision,
      projectRules,
      appVersion,
      updateState,
      checkForUpdates,
      dismissUpdateBanner,
      openDownloadUrl,
      setMode,
      chooseFolder,
      selectRecentFolder,
      setPermissionMode,
      prepareWorkspaceForRun,
      respondApproval,
      getArtifactSyncState,
      saveArtifactToLocal,
      notifyLocalFilesChanged,
      reportNotice,
      releaseSession,
      clearAll,
    }),
    [
      isDesktop,
      mode,
      folder,
      recentFolders,
      permissionMode,
      pendingApproval,
      notice,
      localWorkspaceAvailable,
      disabled,
      localFilesRevision,
      projectRules,
      appVersion,
      updateState,
      checkForUpdates,
      dismissUpdateBanner,
      openDownloadUrl,
      setMode,
      chooseFolder,
      selectRecentFolder,
      setPermissionMode,
      prepareWorkspaceForRun,
      respondApproval,
      getArtifactSyncState,
      saveArtifactToLocal,
      notifyLocalFilesChanged,
      reportNotice,
      releaseSession,
      clearAll,
    ],
  );

  return (
    <DesktopWorkspaceContext.Provider value={value}>{children}</DesktopWorkspaceContext.Provider>
  );
}

export function useDesktopWorkspace() {
  return useContext(DesktopWorkspaceContext);
}

export function DesktopUpdateBanner({ onOpenSettings }: { onOpenSettings: () => void }) {
  const ws = useDesktopWorkspace();
  const status = ws?.updateState.status;
  if (!ws || !ws.isDesktop || !status?.hasUpdate || ws.updateState.dismissed) {
    return null;
  }

  return (
    <div
      role="status"
      data-slot="eap_desktop-update-banner"
      className="border-primary/20 bg-primary-soft/65 text-foreground flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-5 py-2 text-xs"
    >
      <div className="flex min-w-0 items-center gap-2">
        <ArrowUpCircleIcon aria-hidden="true" className="text-primary size-4 shrink-0" />
        <span className="truncate font-medium">
          发现企好AI 桌面端新版本 v{status.latestVersion}（当前 v{status.currentVersion}）
        </span>
        {status.releaseNotes && (
          <span className="text-muted-foreground hidden truncate md:inline">
            · {status.releaseNotes}
          </span>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        {status.downloadUrl ? (
          <Button
            type="button"
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={() => void ws.openDownloadUrl(status.downloadUrl!)}
          >
            <DownloadIcon className="size-3.5" />
            <span>下载新版</span>
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2.5 text-xs"
            onClick={onOpenSettings}
          >
            查看更新说明
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="忽略版本更新提示"
          className="text-muted-foreground hover:text-foreground size-7"
          onClick={ws.dismissUpdateBanner}
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
    </div>
  );
}

/**
 * Bottom utility bar directly below the composer card in Desktop mode:
 * - Cloud / Local Computer selector
 * - When Local Computer is active: ALWAYS shows Folder picker & 3-tier Permission menu (default Tier 2).
 */
export function DesktopWorkspaceControls() {
  const ws = useDesktopWorkspace();
  const isEmptyThread = useAuiState((s) => s.thread.messages.length === 0);
  const [modeOpen, setModeOpen] = useState(false);
  const [folderOpen, setFolderOpen] = useState(false);
  const [permOpen, setPermOpen] = useState(false);

  if (!ws || !ws.isDesktop) {
    return isEmptyThread ? <WebDesktopDownloadHint /> : null;
  }

  const bridge = getDesktopBridge();
  const outdatedShell = Boolean(bridge && !bridge.capabilities?.saveArtifact);
  const activeTier =
    PERMISSION_TIERS.find((item) => item.value === ws.permissionMode) ?? PERMISSION_TIERS[1]!;

  return (
    <div
      data-slot="desktop-workspace-controls"
      className="mt-1.5 flex flex-wrap items-center gap-1 px-1"
    >
      {/* 1. 云端 / 本地电脑 切换 */}
      <Popover open={modeOpen} onOpenChange={setModeOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label="选择运行环境"
            disabled={ws.disabled}
            className={cn(
              "h-7 gap-1.5 rounded-lg px-2 text-xs font-medium shadow-none",
              ws.mode === "local"
                ? "bg-primary-soft/75 text-primary-soft-foreground hover:bg-primary-soft"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {ws.mode === "local" ? (
              <LaptopIcon aria-hidden="true" className="size-3.5" />
            ) : (
              <CloudIcon aria-hidden="true" className="size-3.5" />
            )}
            <span>{ws.mode === "local" ? "本地电脑" : "云端"}</span>
            <ChevronDownIcon aria-hidden="true" className="size-3 opacity-65" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" side="top" sideOffset={8} className="w-64 rounded-xl p-1.5">
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              onClick={() => {
                setModeOpen(false);
                void ws.setMode("cloud");
              }}
              className={cn(
                "hover:bg-accent flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors",
                ws.mode === "cloud" && "bg-primary-soft/60",
              )}
            >
              <CloudIcon
                aria-hidden="true"
                className="text-muted-foreground mt-0.5 size-4 shrink-0"
              />
              <span className="min-w-0 flex-1">
                <span className="text-foreground block text-xs font-medium">云端</span>
                <span className="text-muted-foreground block text-[11px]">
                  仅使用企业知识库、MCP 与云端办公沙箱
                </span>
              </span>
              {ws.mode === "cloud" && (
                <CheckIcon className="text-primary mt-0.5 size-3.5 shrink-0" />
              )}
            </button>
            <button
              type="button"
              disabled={!ws.localWorkspaceAvailable}
              onClick={() => {
                setModeOpen(false);
                void ws.setMode("local");
              }}
              className={cn(
                "hover:bg-accent flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                ws.mode === "local" && "bg-primary-soft/60",
              )}
            >
              <LaptopIcon aria-hidden="true" className="text-primary mt-0.5 size-4 shrink-0" />
              <span className="min-w-0 flex-1">
                <span className="text-foreground block text-xs font-medium">本地电脑</span>
                <span className="text-muted-foreground block text-[11px]">
                  {ws.localWorkspaceAvailable
                    ? "选择本机文件夹，在授权范围内读写与分析"
                    : "当前 Agent 未在后台开启「本地工作区」"}
                </span>
              </span>
              {ws.mode === "local" && (
                <CheckIcon className="text-primary mt-0.5 size-3.5 shrink-0" />
              )}
            </button>
          </div>
        </PopoverContent>
      </Popover>

      {/* 2. 本地电脑模式下：始终显示 文件夹选择 与 三档权限（默认第二档） */}
      {ws.mode === "local" && (
        <>
          <span aria-hidden="true" className="bg-border/80 mx-0.5 h-3.5 w-px" />
          <Popover open={folderOpen} onOpenChange={setFolderOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="选择本地工作区文件夹"
                title={ws.folder?.path ?? "点击选择本地文件夹"}
                disabled={ws.disabled}
                className="text-foreground/85 hover:text-foreground h-7 max-w-[16rem] gap-1.5 rounded-lg px-2 text-xs shadow-none"
              >
                <FolderIcon aria-hidden="true" className="text-primary size-3.5 shrink-0" />
                <span className="truncate">{ws.folder?.name ?? "选择文件夹"}</span>
                <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 opacity-65" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              side="top"
              sideOffset={8}
              className="w-72 rounded-xl p-1.5"
            >
              <div className="flex flex-col gap-1">
                <button
                  type="button"
                  onClick={() => {
                    setFolderOpen(false);
                    void ws.chooseFolder();
                  }}
                  className="hover:bg-accent text-primary flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium transition-colors"
                >
                  <FolderOpenIcon aria-hidden="true" className="size-4 shrink-0" />
                  <span>选择本地文件夹…</span>
                </button>
                {ws.recentFolders.length > 0 && (
                  <div className="border-border/60 mt-0.5 border-t pt-1">
                    <p className="text-muted-foreground px-2.5 py-1 text-[11px]">最近使用的目录</p>
                    {ws.recentFolders.map((item) => (
                      <button
                        key={item.path}
                        type="button"
                        disabled={!item.exists}
                        onClick={() => {
                          setFolderOpen(false);
                          void ws.selectRecentFolder(item);
                        }}
                        className={cn(
                          "hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors disabled:opacity-45",
                          ws.folder?.path === item.path && "bg-primary-soft/60",
                        )}
                      >
                        <FolderIcon
                          aria-hidden="true"
                          className="text-muted-foreground size-3.5 shrink-0"
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-xs font-medium">{item.name}</span>
                          <span className="text-muted-foreground block truncate text-[10px]">
                            {item.exists ? item.path : `${item.path}（已不可用）`}
                          </span>
                        </span>
                        {ws.folder?.path === item.path && (
                          <CheckIcon className="text-primary size-3.5 shrink-0" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
                <p className="text-muted-foreground bg-muted/40 mt-1 rounded-lg px-2.5 py-1.5 text-[11px] leading-4">
                  文件原件保留在本机；仅本轮对话所需片段与图片会发往 EAP 和后台云模型。
                </p>
              </div>
            </PopoverContent>
          </Popover>

          <span aria-hidden="true" className="bg-border/80 mx-0.5 h-3.5 w-px" />
          <Popover open={permOpen} onOpenChange={setPermOpen}>
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                aria-label="本地文件权限档位"
                data-slot="desktop-permission-trigger"
                data-mode={ws.permissionMode}
                className="text-muted-foreground hover:text-foreground h-7 gap-1.5 rounded-lg px-2 text-xs shadow-none"
              >
                <ShieldCheckIcon aria-hidden="true" className="size-3.5 shrink-0" />
                <span>{activeTier.label}</span>
                <ChevronDownIcon aria-hidden="true" className="size-3 shrink-0 opacity-65" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              side="top"
              sideOffset={8}
              className="w-72 rounded-xl p-1.5"
            >
              <div className="flex flex-col gap-0.5">
                {PERMISSION_TIERS.map((tier) => (
                  <button
                    key={tier.value}
                    type="button"
                    onClick={() => {
                      setPermOpen(false);
                      void ws.setPermissionMode(tier.value);
                    }}
                    className={cn(
                      "hover:bg-accent flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors",
                      ws.permissionMode === tier.value && "bg-primary-soft/60",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="text-foreground block text-xs font-medium">
                        {tier.label}
                      </span>
                      <span className="text-muted-foreground block text-[11px] leading-4">
                        {tier.description}
                      </span>
                    </span>
                    {ws.permissionMode === tier.value && (
                      <CheckIcon className="text-primary mt-0.5 size-3.5 shrink-0" />
                    )}
                  </button>
                ))}
              </div>
            </PopoverContent>
          </Popover>
          {ws.projectRules && (
            <span
              data-slot="desktop-project-rules-badge"
              title={`已只读加载工作区根目录 ${ws.projectRules.filename} 项目规范（${ws.projectRules.bytes} 字节${ws.projectRules.truncated ? "，已截断" : ""}）`}
              className="border-border/80 bg-muted/50 text-muted-foreground ms-1 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px]"
            >
              <FileTextIcon aria-hidden="true" className="size-3 shrink-0" />
              <span>{ws.projectRules.filename}</span>
            </span>
          )}
          {outdatedShell && (
            <span
              data-slot="desktop-shell-outdated"
              title="当前运行的桌面壳缺少最新桥接能力，请完全退出并启动新版「企好AI」客户端。"
              className="border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300 ms-1 rounded-md border px-1.5 py-0.5 text-[11px]"
            >
              请重启新版客户端
            </span>
          )}
        </>
      )}
    </div>
  );
}
