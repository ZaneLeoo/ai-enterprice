import {
  FolderMinusIcon,
  MessageSquareIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  SlidersHorizontalIcon,
  TrashIcon,
} from "lucide-react";
import type { ChatProject, Session } from "@/api";
import { Button } from "@/components/ui/button";
import { formatSessionTime } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import { ProjectIconView } from "./project-icon-view";
import { getProjectColorStyle } from "./project-visuals";

export function ProjectOverviewWelcome({
  project,
  onEditProject,
  onEditInstructions,
  onDeleteProject,
}: {
  project: ChatProject;
  onEditProject: () => void;
  onEditInstructions: () => void;
  onDeleteProject: () => void;
}) {
  const colorStyle = getProjectColorStyle(project.color);
  const hasInstructions = Boolean(project.instructions?.trim());

  return (
    <div
      data-slot="eap_project-overview-header"
      className="fade-in slide-in-from-bottom-1 animate-in fill-mode-both mb-5 flex flex-col gap-3 px-1 duration-200"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span
            className={cn(
              "flex size-10 shrink-0 items-center justify-center rounded-xl",
              colorStyle.badgeClass,
            )}
          >
            <ProjectIconView icon={project.icon} className="size-5" />
          </span>
          <div className="min-w-0">
            <h2 className="truncate text-2xl font-semibold tracking-tight">{project.name}</h2>
            {project.description?.trim() && (
              <p className="text-muted-foreground mt-0.5 line-clamp-2 text-sm">
                {project.description.trim()}
              </p>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onEditProject}
            aria-label="编辑项目"
          >
            <PencilIcon className="size-3.5" />
            <span>编辑</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:text-destructive"
            onClick={onDeleteProject}
            aria-label="删除项目"
          >
            <TrashIcon className="size-3.5" />
          </Button>
        </div>
      </div>

      <button
        type="button"
        data-slot="eap_project-instructions-bar"
        onClick={onEditInstructions}
        className="border-border/80 bg-foreground/[0.025] hover:bg-foreground/[0.045] focus-visible:ring-ring flex w-full items-start gap-2.5 rounded-2xl border px-4 py-3 text-left transition-colors outline-none focus-visible:ring-2"
      >
        <SlidersHorizontalIcon className="text-muted-foreground mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium">项目专属指令</span>
            <span className="text-primary text-xs">
              {hasInstructions ? "编辑指令" : "+ 添加指令"}
            </span>
          </div>
          {hasInstructions ? (
            <p className="text-muted-foreground mt-0.5 line-clamp-2 text-xs leading-relaxed">
              {(project.instructions ?? "").trim()}
            </p>
          ) : (
            <p className="text-muted-foreground mt-0.5 text-xs">
              为本项目补充背景资料、输出格式或术语要求，将自动应用于项目内所有对话。
            </p>
          )}
        </div>
      </button>
    </div>
  );
}

export function ProjectOverviewSessions({
  project,
  sessions,
  onSelectSession,
  onTogglePin,
  onRemoveFromProject,
}: {
  project: ChatProject;
  sessions: Session[];
  onSelectSession: (sessionId: string) => void;
  onTogglePin: (sessionId: string, pinned: boolean) => Promise<void>;
  onRemoveFromProject: (sessionId: string) => Promise<void>;
}) {
  const projectSessions = sessions
    .filter((item) => item.status !== "archived" && item.project_id === project.id)
    .sort((a, b) => {
      const pinA = a.pinned_at ? new Date(a.pinned_at).getTime() : 0;
      const pinB = b.pinned_at ? new Date(b.pinned_at).getTime() : 0;
      if (pinA !== pinB) return pinB - pinA;
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });

  return (
    <section
      data-slot="eap_project-overview-sessions"
      aria-label={`${project.name} 项目对话列表`}
      className="mt-2 flex flex-col gap-2 px-1"
    >
      <div className="flex items-center justify-between">
        <span className="text-muted-foreground text-xs font-medium">
          项目内对话（{projectSessions.length}）
        </span>
      </div>

      {projectSessions.length === 0 ? (
        <div className="border-border/70 text-muted-foreground rounded-xl border border-dashed px-4 py-6 text-center text-xs">
          暂无项目对话，在上方输入框发一条消息即可在「{project.name}」中开始新对话。
        </div>
      ) : (
        <div className="divide-border/60 border-border/80 bg-card/40 flex flex-col divide-y overflow-hidden rounded-xl border">
          {projectSessions.map((session) => {
            const isPinned = Boolean(session.pinned_at);
            return (
              <div
                key={session.id}
                className="group/row hover:bg-muted/50 flex items-center justify-between gap-2 px-3.5 py-2.5 transition-colors"
              >
                <button
                  type="button"
                  onClick={() => onSelectSession(session.id)}
                  className="flex min-w-0 flex-1 items-center gap-2.5 text-left outline-none"
                >
                  {isPinned ? (
                    <PinIcon className="text-primary size-3.5 shrink-0" />
                  ) : (
                    <MessageSquareIcon className="text-muted-foreground size-3.5 shrink-0" />
                  )}
                  <span className="min-w-0 flex-1 truncate text-sm font-medium">
                    {session.title || "新对话"}
                  </span>
                </button>
                <div className="flex shrink-0 items-center gap-1">
                  <span className="text-muted-foreground me-1 text-xs tabular-nums">
                    {formatSessionTime(new Date(session.updated_at))}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
                    title={isPinned ? "取消置顶" : "置顶会话"}
                    aria-label={isPinned ? `取消置顶 ${session.title}` : `置顶 ${session.title}`}
                    onClick={() => void onTogglePin(session.id, !isPinned)}
                  >
                    {isPinned ? (
                      <PinOffIcon className="size-3.5" />
                    ) : (
                      <PinIcon className="size-3.5" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 opacity-0 transition-opacity group-hover/row:opacity-100 focus-visible:opacity-100"
                    title="移出项目"
                    aria-label={`将 ${session.title} 移出项目`}
                    onClick={() => void onRemoveFromProject(session.id)}
                  >
                    <FolderMinusIcon className="size-3.5" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
