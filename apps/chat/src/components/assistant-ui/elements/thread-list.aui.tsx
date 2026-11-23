"use client";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ProjectIconView } from "@/components/project-icon-view";
import { getProjectColorStyle } from "@/components/project-visuals";
import {
  useSessionOrganization,
  type SessionOrganizationValue,
} from "@/components/session-organization-context";
import type { ChatProject, Session } from "@/api";
import { cn } from "@/lib/utils";
import {
  AuiIf,
  ThreadListItemMorePrimitive,
  ThreadListItemPrimitive,
  ThreadListPrimitive,
  useAui,
  useAuiState,
} from "@assistant-ui/react";
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FolderInputIcon,
  FolderMinusIcon,
  FolderPlusIcon,
  Loader2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "lucide-react";
import {
  forwardRef,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type FC,
  type ReactNode,
} from "react";

const INITIAL_VISIBLE_RECENT = 20;
const VISIBLE_RECENT_STEP = 20;

const CollapsibleSectionHeader: FC<{
  title: string;
  open: boolean;
  onToggle: () => void;
  actions?: ReactNode;
  "data-slot"?: string;
}> = ({ title, open, onToggle, actions, "data-slot": dataSlot }) => {
  return (
    <div
      data-slot={dataSlot}
      className="group/section flex items-center justify-between gap-1 px-2 pt-3.5 pb-1"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="text-muted-foreground/85 hover:text-foreground focus-visible:ring-ring inline-flex items-center gap-1 rounded-md py-0.5 text-[11.5px] font-medium transition-colors outline-none focus-visible:ring-1"
      >
        <span>{title}</span>
        <ChevronDownIcon
          aria-hidden="true"
          className={cn(
            "size-3 shrink-0 transition-[transform,opacity] duration-150",
            open
              ? "rotate-0 opacity-0 group-hover/section:opacity-100 group-focus-within/section:opacity-100"
              : "-rotate-90 opacity-100",
          )}
        />
      </button>
      {actions && (
        <div className="flex shrink-0 items-center gap-0.5 opacity-80 transition-opacity group-hover/section:opacity-100">
          {actions}
        </div>
      )}
    </div>
  );
};

export const ThreadList: FC = () => {
  const [search, setSearch] = useState("");
  const [recentOpen, setRecentOpen] = useState(true);
  const [archivedOpen, setArchivedOpen] = useState(true);
  const org = useSessionOrganization();
  const hasThreads = useAuiState((s) => s.threads.threadIds.length > 0);
  const hasArchived = useAuiState((s) => s.threads.archivedThreadIds.length > 0);
  const hasAnyThreads = hasThreads || hasArchived;
  const trimmedSearch = search.trim();
  const onSearchSessions = org?.onSearchSessions;

  useEffect(() => {
    if (!onSearchSessions) return;
    const timer = window.setTimeout(() => {
      onSearchSessions(trimmedSearch);
    }, 220);
    return () => window.clearTimeout(timer);
  }, [trimmedSearch, onSearchSessions]);

  const hasVisibleRecent = useMemo(() => {
    if (!hasThreads) return false;
    if (!org || trimmedSearch) return true;
    return org.sessions.some((s) => s.status !== "archived" && !s.pinned_at && !s.project_id);
  }, [hasThreads, org, trimmedSearch]);

  return (
    <ThreadListRoot>
      <ThreadListNew />
      {(hasAnyThreads || (org?.projects.length ?? 0) > 0) && (
        <ThreadListSearch value={search} onValueChange={setSearch} />
      )}
      {org && !trimmedSearch && <SidebarProjectsSection org={org} />}
      {org && !trimmedSearch && <SidebarPinnedSection org={org} />}
      {(hasVisibleRecent || Boolean(trimmedSearch)) && (
        <div data-slot="eap_recent-section" className="flex flex-col gap-0.5">
          {!trimmedSearch && (
            <CollapsibleSectionHeader
              data-slot="eap_recent-section-header"
              title="最近"
              open={recentOpen}
              onToggle={() => setRecentOpen((prev) => !prev)}
            />
          )}
          {(recentOpen || Boolean(trimmedSearch)) && (
            <ThreadListItems searchQuery={hasAnyThreads ? search : ""} />
          )}
        </div>
      )}
      {hasArchived && (
        <div data-slot="eap_archived-section" className="flex flex-col gap-0.5">
          <CollapsibleSectionHeader
            title="已归档"
            open={archivedOpen}
            onToggle={() => setArchivedOpen((prev) => !prev)}
          />
          {archivedOpen && <ThreadListItems archived searchQuery={search} />}
        </div>
      )}
    </ThreadListRoot>
  );
};

const SidebarProjectsSection: FC<{ org: SessionOrganizationValue }> = ({ org }) => {
  const [sectionOpen, setSectionOpen] = useState(true);
  const [expandedProjects, setExpandedProjects] = useState<Record<string, boolean>>({});
  const [openMenuProjectId, setOpenMenuProjectId] = useState<string | null>(null);

  const sessionsByProject = useMemo(() => {
    const map = new Map<string, Session[]>();
    for (const session of org.sessions) {
      if (session.status === "archived" || !session.project_id) continue;
      const list = map.get(session.project_id) ?? [];
      list.push(session);
      map.set(session.project_id, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime());
    }
    return map;
  }, [org.sessions]);

  const activeSessionProjectId = useMemo(() => {
    if (!org.activeSessionId) return null;
    return org.sessions.find((s) => s.id === org.activeSessionId)?.project_id ?? null;
  }, [org.activeSessionId, org.sessions]);

  function isProjectExpanded(projectId: string): boolean {
    if (projectId in expandedProjects) return Boolean(expandedProjects[projectId]);
    return projectId === org.viewingProjectId || projectId === activeSessionProjectId;
  }

  function toggleProjectExpanded(projectId: string) {
    setExpandedProjects((prev) => ({
      ...prev,
      [projectId]: !isProjectExpanded(projectId),
    }));
  }

  return (
    <div data-slot="eap_projects-section" className="flex flex-col gap-0.5">
      <CollapsibleSectionHeader
        data-slot="eap_projects-section-header"
        title="项目"
        open={sectionOpen}
        onToggle={() => setSectionOpen((prev) => !prev)}
        actions={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="新建项目"
            title="新建项目"
            className="text-muted-foreground hover:text-foreground size-6"
            onClick={org.onOpenCreateProject}
          >
            <PlusIcon className="size-3.5" />
          </Button>
        }
      />

      {sectionOpen && (
        <div className="flex flex-col gap-0.5">
          {org.projects.length === 0 ? (
            <button
              type="button"
              data-slot="eap_projects-empty-create"
              onClick={org.onOpenCreateProject}
              className="text-muted-foreground hover:bg-sidebar-accent hover:text-foreground flex h-8.5 items-center gap-2 rounded-[10px] px-2.5 text-left text-[13px] transition-colors"
            >
              <FolderPlusIcon className="size-3.5 shrink-0" />
              <span>新建项目</span>
            </button>
          ) : (
            org.projects.map((project) => {
              const colorStyle = getProjectColorStyle(project.color);
              const projectSessions = sessionsByProject.get(project.id) ?? [];
              const expanded = isProjectExpanded(project.id);
              const isOverviewActive = org.viewingProjectId === project.id && !org.activeSessionId;

              return (
                <div
                  key={project.id}
                  data-slot="eap_project-folder"
                  className="flex flex-col gap-0.5"
                >
                  <div
                    className={cn(
                      "group/proj hover:bg-sidebar-accent relative flex h-8.5 items-center rounded-[10px] transition-colors",
                      isOverviewActive &&
                        "bg-sidebar-accent-active text-sidebar-accent-foreground font-medium",
                    )}
                  >
                    <button
                      type="button"
                      aria-label={
                        expanded ? `收起项目 ${project.name}` : `展开项目 ${project.name}`
                      }
                      aria-expanded={expanded}
                      onClick={() => toggleProjectExpanded(project.id)}
                      className="text-muted-foreground hover:text-foreground flex size-6 shrink-0 items-center justify-center rounded-md ps-1"
                    >
                      {expanded ? (
                        <ChevronDownIcon className="size-3" />
                      ) : (
                        <ChevronRightIcon className="size-3" />
                      )}
                    </button>
                    <button
                      type="button"
                      data-slot="eap_project-trigger"
                      onClick={() => {
                        setExpandedProjects((prev) => ({ ...prev, [project.id]: true }));
                        org.onSelectProject(project.id);
                      }}
                      className="flex h-full min-w-0 flex-1 items-center gap-2 pe-7 text-left text-[13.5px] outline-none"
                    >
                      <ProjectIconView
                        icon={project.icon}
                        className={cn("size-4 shrink-0", colorStyle.iconClass)}
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">{project.name}</span>
                      {projectSessions.length > 0 && (
                        <span className="text-muted-foreground/80 shrink-0 text-[11px] tabular-nums group-hover/proj:hidden">
                          {projectSessions.length}
                        </span>
                      )}
                    </button>

                    <Popover
                      open={openMenuProjectId === project.id}
                      onOpenChange={(open) => setOpenMenuProjectId(open ? project.id : null)}
                    >
                      <PopoverTrigger asChild>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          aria-label={`项目 ${project.name} 更多操作`}
                          className="data-[state=open]:bg-accent absolute end-1 top-1/2 size-6 -translate-y-1/2 p-0 opacity-0 group-hover/proj:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
                        >
                          <MoreHorizontalIcon className="size-3.5" />
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent
                        side="right"
                        align="start"
                        sideOffset={6}
                        className="w-44 rounded-xl p-1.5"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuProjectId(null);
                            org.onOpenEditProject(project, false);
                          }}
                          className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
                        >
                          <PencilIcon className="size-3.5 shrink-0" />
                          <span>编辑项目与指令</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setOpenMenuProjectId(null);
                            org.onRequestDeleteProject(project);
                          }}
                          className="text-destructive hover:bg-destructive/10 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
                        >
                          <TrashIcon className="size-3.5 shrink-0" />
                          <span>删除项目</span>
                        </button>
                      </PopoverContent>
                    </Popover>
                  </div>

                  {expanded && projectSessions.length > 0 && (
                    <div className="border-border/60 ms-3.5 flex flex-col gap-0.5 border-s ps-2">
                      {projectSessions.map((session) => (
                        <OrganizedSessionRow key={session.id} session={session} org={org} compact />
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};

const SidebarPinnedSection: FC<{ org: SessionOrganizationValue }> = ({ org }) => {
  const [open, setOpen] = useState(true);
  const pinnedSessions = useMemo(() => {
    return org.sessions
      .filter((s) => s.status !== "archived" && Boolean(s.pinned_at))
      .sort((a, b) => {
        const tA = a.pinned_at ? new Date(a.pinned_at).getTime() : 0;
        const tB = b.pinned_at ? new Date(b.pinned_at).getTime() : 0;
        return tB - tA;
      });
  }, [org.sessions]);

  if (pinnedSessions.length === 0) return null;

  return (
    <div data-slot="eap_pinned-section" className="flex flex-col gap-0.5">
      <CollapsibleSectionHeader
        data-slot="eap_pinned-section-header"
        title="已置顶"
        open={open}
        onToggle={() => setOpen((prev) => !prev)}
      />
      {open &&
        pinnedSessions.map((session) => (
          <OrganizedSessionRow key={session.id} session={session} org={org} showPinIcon />
        ))}
    </div>
  );
};

const OrganizedSessionRow: FC<{
  session: Session;
  org: SessionOrganizationValue;
  compact?: boolean;
  showPinIcon?: boolean;
}> = ({ session, org, compact = false, showPinIcon = false }) => {
  const isActive = org.activeSessionId === session.id;
  const isPinned = Boolean(session.pinned_at);
  const [menuOpen, setMenuOpen] = useState(false);
  const [showMoveList, setShowMoveList] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameVal, setRenameVal] = useState(session.title);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isRenaming) {
      inputRef.current?.select();
    }
  }, [isRenaming]);

  async function commitRename() {
    const next = renameVal.trim();
    setIsRenaming(false);
    if (!next || next === session.title) return;
    await org.onRenameSession(session.id, next);
  }

  return (
    <div
      data-slot="eap_organized-session-item"
      data-active={isActive ? "" : undefined}
      className={cn(
        "group/item hover:bg-sidebar-accent data-active:bg-sidebar-accent-active data-active:text-sidebar-accent-foreground data-active:font-medium relative flex items-center rounded-[10px] transition-colors",
        compact ? "h-8" : "h-8.5",
      )}
    >
      {isRenaming ? (
        <Input
          ref={inputRef}
          autoFocus
          aria-label="重命名会话"
          value={renameVal}
          onChange={(e) => setRenameVal(e.target.value)}
          onBlur={() => void commitRename()}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              void commitRename();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setIsRenaming(false);
            }
          }}
          className="h-7 min-w-0 flex-1 ps-2.5 pe-2 text-sm"
        />
      ) : (
        <button
          type="button"
          onClick={() => org.onSelectSession(session.id)}
          className="focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center gap-1.5 rounded-[10px] px-2.5 text-start text-[13px] outline-none group-hover/item:pe-14 group-focus-within/item:pe-14 group-data-active/item:pe-14 focus-visible:ring-1"
        >
          {showPinIcon && <PinIcon className="text-muted-foreground/75 size-3 shrink-0" />}
          <span className="min-w-0 flex-1 truncate">{session.title || "新对话"}</span>
        </button>
      )}

      {!isRenaming && (
        <div className="absolute end-1 top-1/2 flex -translate-y-1/2 items-center gap-0.5 opacity-0 transition-opacity group-hover/item:opacity-100 group-focus-within/item:opacity-100 group-data-active/item:opacity-100">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title={isPinned ? "取消置顶" : "置顶"}
            aria-label={isPinned ? `取消置顶 ${session.title}` : `置顶 ${session.title}`}
            onClick={() => void org.onTogglePinSession(session.id, !isPinned)}
            className="text-muted-foreground hover:text-foreground size-6 p-0"
          >
            {isPinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />}
          </Button>
          <Popover
            open={menuOpen}
            onOpenChange={(open) => {
              setMenuOpen(open);
              if (!open) setShowMoveList(false);
            }}
          >
            <PopoverTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="更多操作"
                className="data-[state=open]:bg-accent size-6 p-0"
              >
                <MoreHorizontalIcon className="size-3.5" />
              </Button>
            </PopoverTrigger>
            <PopoverContent
              side="right"
              align="start"
              sideOffset={6}
              className="w-48 rounded-xl p-1.5"
            >
              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void org.onTogglePinSession(session.id, !isPinned);
                }}
                className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
              >
                {isPinned ? (
                  <PinOffIcon className="size-3.5 shrink-0" />
                ) : (
                  <PinIcon className="size-3.5 shrink-0" />
                )}
                <span>{isPinned ? "取消置顶" : "置顶"}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  setRenameVal(session.title);
                  setIsRenaming(true);
                }}
                className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
              >
                <PencilIcon className="size-3.5 shrink-0" />
                <span>重命名</span>
              </button>

              <button
                type="button"
                onClick={() => setShowMoveList((prev) => !prev)}
                className="hover:bg-accent flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
              >
                <span className="flex items-center gap-2">
                  <FolderInputIcon className="size-3.5 shrink-0" />
                  <span>移至项目</span>
                </span>
                {showMoveList ? (
                  <ChevronDownIcon className="size-3" />
                ) : (
                  <ChevronRightIcon className="size-3" />
                )}
              </button>

              {showMoveList && (
                <div className="bg-muted/40 my-1 flex flex-col gap-0.5 rounded-lg p-1">
                  {org.projects.map((proj) => (
                    <ProjectMoveOption
                      key={proj.id}
                      project={proj}
                      selected={session.project_id === proj.id}
                      onSelect={() => {
                        setMenuOpen(false);
                        void org.onMoveSessionToProject(session.id, proj.id);
                      }}
                    />
                  ))}
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      org.onOpenCreateProject();
                    }}
                    className="text-primary hover:bg-accent flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs"
                  >
                    <FolderPlusIcon className="size-3.5 shrink-0" />
                    <span>新建项目…</span>
                  </button>
                </div>
              )}

              {session.project_id && (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    void org.onMoveSessionToProject(session.id, null);
                  }}
                  className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
                >
                  <FolderMinusIcon className="size-3.5 shrink-0" />
                  <span>移出项目</span>
                </button>
              )}

              <Separator className="my-1" />

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void org.onArchiveSession(session.id);
                }}
                className="hover:bg-accent flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
              >
                <ArchiveIcon className="size-3.5 shrink-0" />
                <span>归档</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMenuOpen(false);
                  void org.onDeleteSession(session.id);
                }}
                className="text-destructive hover:bg-destructive/10 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors"
              >
                <TrashIcon className="size-3.5 shrink-0" />
                <span>删除</span>
              </button>
            </PopoverContent>
          </Popover>
        </div>
      )}
    </div>
  );
};

const ProjectMoveOption: FC<{
  project: ChatProject;
  selected: boolean;
  onSelect: () => void;
}> = ({ project, selected, onSelect }) => {
  const colorStyle = getProjectColorStyle(project.color);
  return (
    <button
      type="button"
      onClick={onSelect}
      className="hover:bg-accent flex w-full items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors"
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <ProjectIconView
          icon={project.icon}
          className={cn("size-3.5 shrink-0", colorStyle.iconClass)}
        />
        <span className="truncate">{project.name}</span>
      </span>
      {selected && <CheckIcon className="text-primary size-3 shrink-0" />}
    </button>
  );
};

export const ThreadListSearch = forwardRef<
  HTMLInputElement,
  Omit<ComponentPropsWithoutRef<typeof Input>, "value" | "onChange"> & {
    value: string;
    onValueChange: (value: string) => void;
  }
>(({ className, value, onValueChange, ...props }, ref) => {
  return (
    <div data-slot="aui_thread-list-search" className="relative pt-1.5">
      <SearchIcon
        data-slot="aui_thread-list-search-icon"
        className="text-muted-foreground/80 pointer-events-none absolute start-2.5 top-[calc(50%+3px)] size-3.5 -translate-y-1/2"
      />
      <Input
        ref={ref}
        type="search"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
        aria-label="搜索会话"
        placeholder="搜索会话"
        className={cn(
          "bg-foreground/[0.04] hover:bg-foreground/[0.06] focus-visible:bg-background focus-visible:ring-border dark:bg-foreground/[0.05] dark:hover:bg-foreground/[0.08] dark:focus-visible:bg-card h-8.5 rounded-[10px] border-0 ps-8 text-[13px] shadow-none transition-colors focus-visible:ring-1",
          className,
        )}
        {...props}
      />
    </div>
  );
});

ThreadListSearch.displayName = "ThreadListSearch";

export const ThreadListRoot: FC<ComponentPropsWithoutRef<typeof ThreadListPrimitive.Root>> = ({
  className,
  ...props
}) => {
  return (
    <ThreadListPrimitive.Root
      data-slot="aui_thread-list-root"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    />
  );
};

export const ThreadListItems: FC<
  ComponentPropsWithoutRef<"div"> & {
    archived?: boolean;
    searchQuery?: string;
  }
> = ({ archived = false, className, searchQuery = "", ...props }) => {
  return (
    <div
      data-slot="aui_thread-list-items"
      className={cn("flex flex-col gap-0.5", className)}
      {...props}
    >
      <AuiIf condition={(s) => s.threads.isLoading}>
        <ThreadListSkeleton />
      </AuiIf>
      <AuiIf condition={(s) => !s.threads.isLoading}>
        <ThreadListItemGroups archived={archived} searchQuery={searchQuery} />
      </AuiIf>
    </div>
  );
};

export type ThreadListGroup = { label: string; indices: number[] };

/**
 * Filters the thread list by title and orders matches chronologically (most recent first).
 * When not searching in regular view, hides chats already displayed in Pinned or Project
 * sections so every conversation has a single clean home in the sidebar.
 */
export const useThreadListGroups = (searchQuery = "", archived = false) => {
  const org = useSessionOrganization();
  const threadIds = useAuiState((s) =>
    archived ? s.threads.archivedThreadIds : s.threads.threadIds,
  );
  const threadItems = useAuiState((s) => s.threads.threadItems);
  const query = searchQuery.trim().toLowerCase();

  const hiddenOrganizedIds = useMemo(() => {
    if (!org || archived || query) return null;
    const set = new Set<string>();
    for (const s of org.sessions) {
      if (s.status === "archived") continue;
      if (s.pinned_at || s.project_id) {
        set.add(s.id);
      }
    }
    return set;
  }, [org, archived, query]);

  return useMemo(() => {
    const itemsById = new Map(threadItems.map((item) => [item.id, item]));
    const dates = threadIds.map((id) => itemsById.get(id)?.lastMessageAt);
    const filteredIndices = threadIds
      .map((id, index) => ({ id, index }))
      .filter(({ id }) => {
        if (hiddenOrganizedIds?.has(id)) return false;
        return !query || (itemsById.get(id)?.title || "新对话").toLowerCase().includes(query);
      })
      .map(({ index }) => index);
    const time = (index: number) => dates[index]?.getTime() ?? Number.MAX_SAFE_INTEGER;
    const sorted = [...filteredIndices].sort((a, b) => time(b) - time(a));
    return { threadIds, filteredIndices: sorted, groups: null as ThreadListGroup[] | null };
  }, [threadIds, threadItems, query, hiddenOrganizedIds]);
};

const ThreadListItemGroups: FC<{ archived?: boolean; searchQuery?: string }> = ({
  archived = false,
  searchQuery = "",
}) => {
  const org = useSessionOrganization();
  const { threadIds, filteredIndices } = useThreadListGroups(searchQuery, archived);
  const query = searchQuery.trim();
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_VISIBLE_RECENT);
  const sentinelRef = useRef<HTMLDivElement>(null);

  const effectiveIndices = query ? filteredIndices : filteredIndices.slice(0, visibleLimit);
  const hasMoreLocal = !query && visibleLimit < filteredIndices.length;
  const hasMoreRemote = !archived && !query && Boolean(org?.hasMoreSessions);
  const showSentinel = hasMoreLocal || hasMoreRemote;

  useEffect(() => {
    if (!showSentinel) return;
    const node = sentinelRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (hasMoreLocal) {
          setVisibleLimit((prev) => prev + VISIBLE_RECENT_STEP);
        }
        if (hasMoreRemote && org && !org.loadingMoreSessions) {
          void org.onLoadMoreSessions();
        }
      },
      { rootMargin: "120px 0px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [showSentinel, hasMoreLocal, hasMoreRemote, org]);

  if (query && filteredIndices.length === 0) {
    return (
      <div data-slot="aui_thread-list-empty" className="text-muted-foreground px-2.5 py-4 text-sm">
        没有匹配的对话
      </div>
    );
  }

  return (
    <>
      {effectiveIndices.map((index) => (
        <ThreadListPrimitive.ItemByIndex
          key={threadIds[index]}
          index={index}
          archived={archived}
          components={{ ThreadListItem }}
        />
      ))}
      {showSentinel && (
        <div
          ref={sentinelRef}
          data-slot="eap_thread-list-sentinel"
          className="flex items-center justify-center py-1.5"
        >
          {org?.loadingMoreSessions && (
            <span className="text-muted-foreground inline-flex items-center gap-1.5 text-xs">
              <Loader2Icon className="size-3 animate-spin" />
              <span>正在加载更多对话…</span>
            </span>
          )}
        </div>
      )}
    </>
  );
};

export const ThreadListNew = forwardRef<
  HTMLButtonElement,
  ComponentPropsWithoutRef<typeof Button> & { labelClassName?: string }
>(({ className, labelClassName, children, ...props }, ref) => {
  return (
    <ThreadListPrimitive.New asChild>
      <Button
        ref={ref}
        variant="ghost"
        data-slot="aui_thread-list-new"
        className={cn(
          "border-border bg-background text-foreground hover:bg-background/90 dark:bg-card dark:hover:bg-card/90 h-9.5 justify-between rounded-xl border px-3 text-[13.5px] font-medium shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-[background-color,box-shadow,transform] duration-150 active:scale-[0.985] motion-reduce:transition-none dark:shadow-none",
          className,
        )}
        {...props}
      >
        {children ?? (
          <>
            <span className="flex min-w-0 items-center gap-2">
              <PlusIcon
                data-slot="aui_thread-list-new-icon"
                className="text-foreground/80 size-4 shrink-0"
              />
              <span
                data-slot="aui_thread-list-new-label"
                className={cn("whitespace-nowrap", labelClassName)}
              >
                新建对话
              </span>
            </span>
            <kbd
              aria-hidden="true"
              className="border-border/80 bg-sidebar/70 text-muted-foreground/75 hidden items-center rounded-md border px-1.5 py-0.5 font-sans text-[10.5px] leading-none font-normal tracking-tight sm:inline-flex"
            >
              Ctrl K
            </kbd>
          </>
        )}
      </Button>
    </ThreadListPrimitive.New>
  );
});

ThreadListNew.displayName = "ThreadListNew";

const ThreadListSkeleton: FC = () => {
  return (
    <div role="status" aria-label="Loading threads" className="flex flex-col gap-0.5">
      {Array.from({ length: 5 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          data-slot="aui_thread-list-skeleton-wrapper"
          className="flex h-8 items-center px-2.5"
        >
          <Skeleton data-slot="aui_thread-list-skeleton" className="h-3.5 w-full" />
        </div>
      ))}
    </div>
  );
};

export const ThreadListItem: FC = () => {
  const org = useSessionOrganization();
  const isRunning = useAuiState((s) => s.threadListItem.isRunning);
  const isArchived = useAuiState((s) => s.threadListItem.status === "archived");
  const itemId = useAuiState((s) => s.threadListItem.id);
  const title = useAuiState((s) => s.threadListItem.title) ?? "新对话";
  const [isRenaming, setIsRenaming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const session = org?.sessions.find((item) => item.id === itemId);
  const isPinned = Boolean(session?.pinned_at);

  useEffect(() => {
    if (isRenaming || !restoreFocusRef.current) return;
    restoreFocusRef.current = false;
    triggerRef.current?.focus();
  }, [isRenaming]);

  return (
    <ThreadListItemPrimitive.Root
      data-slot="aui_thread-list-item"
      className="group/item hover:bg-sidebar-accent data-active:bg-sidebar-accent-active data-active:text-sidebar-accent-foreground data-active:font-medium has-focus-visible:bg-sidebar-accent has-data-[state=open]:bg-sidebar-accent relative flex h-8.5 items-center rounded-[10px] transition-colors"
    >
      {isRenaming ? (
        <ThreadListItemRename
          onDone={(restoreFocus) => {
            restoreFocusRef.current = restoreFocus;
            setIsRenaming(false);
          }}
        />
      ) : (
        <ThreadListItemPrimitive.Trigger
          ref={triggerRef}
          data-slot="aui_thread-list-item-trigger"
          className={cn(
            "focus-visible:ring-ring/50 flex h-full min-w-0 flex-1 items-center rounded-[10px] px-2.5 text-start text-[13px] outline-none focus-visible:ring-1",
            org && !isArchived
              ? "group-hover/item:pe-14 group-has-focus-visible/item:pe-14 group-has-data-[state=open]/item:pe-14 group-data-active/item:pe-14"
              : "group-hover/item:pe-9 group-has-focus-visible/item:pe-9 group-has-data-[state=open]/item:pe-9 group-data-active/item:pe-9",
          )}
        >
          {isRunning && (
            <Loader2Icon
              aria-hidden
              data-slot="aui_thread-list-item-running"
              className="text-muted-foreground me-1.5 size-3.5 shrink-0 animate-spin"
            />
          )}
          <span data-slot="aui_thread-list-item-title" className="min-w-0 flex-1 truncate">
            <ThreadListItemPrimitive.Title fallback="新对话" />
          </span>
          {isRunning && <span className="sr-only">Running</span>}
        </ThreadListItemPrimitive.Trigger>
      )}
      {!isRenaming && org && !isArchived && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          title={isPinned ? "取消置顶" : "置顶"}
          aria-label={isPinned ? `取消置顶 ${title}` : `置顶 ${title}`}
          data-slot="eap_thread-list-item-quick-pin"
          onClick={() => void org.onTogglePinSession(itemId, !isPinned)}
          className="text-muted-foreground hover:text-foreground absolute end-7.5 top-1/2 size-6 -translate-y-1/2 p-0 opacity-0 group-hover/item:opacity-100 group-has-focus-visible/item:opacity-100 group-data-active/item:opacity-100 group-has-data-[state=open]/item:opacity-100"
        >
          {isPinned ? <PinOffIcon className="size-3.5" /> : <PinIcon className="size-3.5" />}
        </Button>
      )}
      <ThreadListItemMore
        itemId={itemId}
        archived={isArchived}
        onRename={() => setIsRenaming(true)}
      />
    </ThreadListItemPrimitive.Root>
  );
};

const ThreadListItemRename: FC<{
  onDone: (restoreFocus: boolean) => void;
}> = ({ onDone }) => {
  const aui = useAui();
  const title = useAuiState((s) => s.threadListItem.title) ?? "";
  const [value, setValue] = useState(title);
  const inputRef = useRef<HTMLInputElement>(null);
  const settledRef = useRef(false);

  useEffect(() => {
    inputRef.current?.select();
  }, []);

  const commit = (restoreFocus: boolean) => {
    if (settledRef.current) return;
    settledRef.current = true;

    const next = value.trim();
    if (!next || next === title) {
      onDone(restoreFocus);
      return;
    }

    // Deferred so a synchronous throw lands on the rejection path too.
    Promise.resolve()
      .then(() => aui.threadListItem.rename(next))
      .then(
        () => onDone(restoreFocus),
        () => {
          settledRef.current = false;
          if (restoreFocus) inputRef.current?.focus();
        },
      );
  };

  const cancel = () => {
    if (settledRef.current) return;
    settledRef.current = true;
    onDone(true);
  };

  return (
    <Input
      ref={inputRef}
      autoFocus
      data-slot="aui_thread-list-item-rename"
      aria-label="重命名会话"
      value={value}
      className="h-7 min-w-0 flex-1 ps-2.5 pe-9 text-sm"
      onChange={(event) => setValue(event.target.value)}
      onBlur={() => commit(false)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          commit(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          cancel();
        }
      }}
    />
  );
};

const ThreadListItemMore: FC<{
  itemId: string;
  archived: boolean;
  onRename: () => void;
}> = ({ itemId, archived, onRename }) => {
  const org = useSessionOrganization();
  const [showMoveList, setShowMoveList] = useState(false);
  const session = org?.sessions.find((item) => item.id === itemId);
  const isPinned = Boolean(session?.pinned_at);
  const currentProjectId = session?.project_id ?? null;

  return (
    <ThreadListItemMorePrimitive.Root
      sharedFocusGroup
      onOpenChange={(open) => {
        if (!open) setShowMoveList(false);
      }}
    >
      <ThreadListItemMorePrimitive.Trigger asChild>
        <Button
          variant="ghost"
          size="icon"
          data-slot="aui_thread-list-item-more"
          className="data-[state=open]:bg-accent absolute end-1 top-1/2 size-6 -translate-y-1/2 p-0 opacity-0 group-hover/item:opacity-100 group-has-focus-visible/item:opacity-100 group-data-active/item:opacity-100 data-[state=open]:opacity-100"
        >
          <MoreHorizontalIcon className="size-3.5" />
          <span className="sr-only">更多操作</span>
        </Button>
      </ThreadListItemMorePrimitive.Trigger>
      <ThreadListItemMorePrimitive.Content
        side="right"
        align="start"
        sideOffset={6}
        data-slot="aui_thread-list-item-more-content"
        className="bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-40 overflow-hidden rounded-xl border p-1.5"
      >
        {org && !archived && (
          <ThreadListItemMorePrimitive.Item
            data-slot="aui_thread-list-item-more-item"
            className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
            onSelect={() => void org.onTogglePinSession(itemId, !isPinned)}
          >
            {isPinned ? <PinOffIcon className="size-4" /> : <PinIcon className="size-4" />}
            {isPinned ? "取消置顶" : "置顶"}
          </ThreadListItemMorePrimitive.Item>
        )}
        <ThreadListItemMorePrimitive.Item
          data-slot="aui_thread-list-item-more-item"
          className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
          onSelect={onRename}
        >
          <PencilIcon className="size-4" />
          重命名
        </ThreadListItemMorePrimitive.Item>
        {org && !archived && (
          <>
            <ThreadListItemMorePrimitive.Item
              data-slot="aui_thread-list-item-more-item"
              className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
              onSelect={(event) => {
                event.preventDefault();
                setShowMoveList((prev) => !prev);
              }}
            >
              <span className="flex items-center gap-2">
                <FolderInputIcon className="size-4" />
                移至项目
              </span>
              {showMoveList ? (
                <ChevronDownIcon className="size-3.5" />
              ) : (
                <ChevronRightIcon className="size-3.5" />
              )}
            </ThreadListItemMorePrimitive.Item>
            {showMoveList && (
              <div className="bg-muted/40 my-1 flex flex-col gap-0.5 rounded-lg p-1">
                {org.projects.map((proj) => {
                  const colorStyle = getProjectColorStyle(proj.color);
                  return (
                    <ThreadListItemMorePrimitive.Item
                      key={proj.id}
                      data-slot="aui_thread-list-item-more-item"
                      className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs outline-none select-none"
                      onSelect={() => void org.onMoveSessionToProject(itemId, proj.id)}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <ProjectIconView
                          icon={proj.icon}
                          className={cn("size-3.5 shrink-0", colorStyle.iconClass)}
                        />
                        <span className="truncate">{proj.name}</span>
                      </span>
                      {currentProjectId === proj.id && (
                        <CheckIcon className="text-primary size-3 shrink-0" />
                      )}
                    </ThreadListItemMorePrimitive.Item>
                  );
                })}
                <ThreadListItemMorePrimitive.Item
                  data-slot="aui_thread-list-item-more-item"
                  className="text-primary hover:bg-accent focus:bg-accent flex items-center gap-1.5 rounded-md px-2 py-1 text-xs outline-none select-none"
                  onSelect={org.onOpenCreateProject}
                >
                  <FolderPlusIcon className="size-3.5 shrink-0" />
                  新建项目…
                </ThreadListItemMorePrimitive.Item>
              </div>
            )}
            {currentProjectId && (
              <ThreadListItemMorePrimitive.Item
                data-slot="aui_thread-list-item-more-item"
                className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
                onSelect={() => void org.onMoveSessionToProject(itemId, null)}
              >
                <FolderMinusIcon className="size-4" />
                移出项目
              </ThreadListItemMorePrimitive.Item>
            )}
          </>
        )}
        {archived ? (
          <ThreadListItemPrimitive.Unarchive asChild>
            <ThreadListItemMorePrimitive.Item
              data-slot="aui_thread-list-item-more-item"
              className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
            >
              <ArchiveRestoreIcon className="size-4" />
              取消归档
            </ThreadListItemMorePrimitive.Item>
          </ThreadListItemPrimitive.Unarchive>
        ) : (
          <ThreadListItemPrimitive.Archive asChild>
            <ThreadListItemMorePrimitive.Item
              data-slot="aui_thread-list-item-more-item"
              className="hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
            >
              <ArchiveIcon className="size-4" />
              归档
            </ThreadListItemMorePrimitive.Item>
          </ThreadListItemPrimitive.Archive>
        )}
        <ThreadListItemPrimitive.Delete asChild>
          <ThreadListItemMorePrimitive.Item
            data-slot="aui_thread-list-item-more-item"
            className="text-destructive hover:bg-destructive/10 hover:text-destructive focus:bg-destructive/10 focus:text-destructive flex items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none"
          >
            <TrashIcon className="size-4" />
            删除
          </ThreadListItemMorePrimitive.Item>
        </ThreadListItemPrimitive.Delete>
      </ThreadListItemMorePrimitive.Content>
    </ThreadListItemMorePrimitive.Root>
  );
};
