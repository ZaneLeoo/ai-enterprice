import { useEffect, useRef, useState } from "react";
import { Loader2Icon } from "lucide-react";
import type {
  ChatProject,
  ChatProjectCreate,
  ChatProjectUpdate,
  ProjectColor,
  ProjectIcon,
} from "@/api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { PROJECT_COLOR_OPTIONS, PROJECT_ICON_OPTIONS } from "./project-visuals";

function ProjectDialogForm({
  mode,
  project,
  focusInstructions,
  onClose,
  onSave,
}: {
  mode: "create" | "edit";
  project: ChatProject | null;
  focusInstructions: boolean;
  onClose: () => void;
  onSave: (payload: ChatProjectCreate | ChatProjectUpdate) => Promise<void>;
}) {
  const [name, setName] = useState(() => (mode === "edit" && project ? project.name : ""));
  const [description, setDescription] = useState(() =>
    mode === "edit" && project ? (project.description ?? "") : "",
  );
  const [instructions, setInstructions] = useState(() =>
    mode === "edit" && project ? (project.instructions ?? "") : "",
  );
  const [icon, setIcon] = useState<ProjectIcon>(() =>
    mode === "edit" && project?.icon ? project.icon : "folder",
  );
  const [color, setColor] = useState<ProjectColor>(() =>
    mode === "edit" && project?.color ? project.color : "blue",
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const instructionsRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (focusInstructions) {
        instructionsRef.current?.focus();
      } else {
        nameRef.current?.focus();
      }
    }, 30);
    return () => window.clearTimeout(timer);
  }, [focusInstructions]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const cleanName = name.trim();
    if (!cleanName) {
      setError("请输入项目名称。");
      nameRef.current?.focus();
      return;
    }
    setSaving(true);
    setError("");
    try {
      await onSave({
        name: cleanName,
        description: description.trim(),
        instructions: instructions.trim(),
        icon,
        color,
      });
      onClose();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "保存项目失败，请稍后重试。");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="eap-project-name" className="text-xs font-medium">
          项目名称
        </label>
        <Input
          id="eap-project-name"
          ref={nameRef}
          value={name}
          maxLength={60}
          placeholder="例如：Q4 营收复盘、华东供应链改造"
          onChange={(event) => setName(event.target.value)}
        />
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">图标</span>
          <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="选择项目图标">
            {PROJECT_ICON_OPTIONS.map((opt) => {
              const IconComp = opt.Icon;
              const active = icon === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={opt.label}
                  title={opt.label}
                  onClick={() => setIcon(opt.value)}
                  className={cn(
                    "flex size-8 items-center justify-center rounded-lg border transition-colors",
                    active
                      ? "border-primary bg-primary-soft text-primary-soft-foreground"
                      : "border-border hover:bg-muted text-muted-foreground",
                  )}
                >
                  <IconComp className="size-4" />
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <span className="text-xs font-medium">颜色</span>
          <div
            className="flex flex-wrap items-center gap-2 pt-1"
            role="radiogroup"
            aria-label="选择项目颜色"
          >
            {PROJECT_COLOR_OPTIONS.map((opt) => {
              const active = color === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  aria-label={opt.label}
                  title={opt.label}
                  onClick={() => setColor(opt.value)}
                  className={cn(
                    "flex size-7 items-center justify-center rounded-full border-2 transition-transform",
                    active ? "border-foreground scale-105" : "border-transparent hover:scale-105",
                  )}
                >
                  <span className={cn("size-4 rounded-full", opt.swatchClass)} />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor="eap-project-desc" className="text-xs font-medium">
          简介（可选）
        </label>
        <Input
          id="eap-project-desc"
          value={description}
          maxLength={300}
          placeholder="简述该项目的目标或范围"
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between">
          <label htmlFor="eap-project-instructions" className="text-xs font-medium">
            项目专属指令（可选）
          </label>
          <span className="text-muted-foreground text-[11px] tabular-nums">
            {instructions.length} / 8000
          </span>
        </div>
        <textarea
          id="eap-project-instructions"
          ref={instructionsRef}
          value={instructions}
          maxLength={8000}
          rows={4}
          placeholder="例如：本项目围绕华东区 Q4 渠道预算开展；回答优先采用结论先行 + Markdown 表格，金额统一以万元保留一位小数。"
          onChange={(event) => setInstructions(event.target.value)}
          className="border-input bg-background placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-ring/50 w-full resize-y rounded-lg border px-3 py-2 text-sm leading-relaxed outline-none focus-visible:ring-[3px]"
        />
      </div>

      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
          取消
        </Button>
        <Button type="submit" disabled={saving}>
          {saving && <Loader2Icon className="size-3.5 animate-spin" />}
          {mode === "create" ? "创建项目" : "保存更改"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function ProjectDialog({
  open,
  mode,
  project,
  focusInstructions = false,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  mode: "create" | "edit";
  project: ChatProject | null;
  focusInstructions?: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (payload: ChatProjectCreate | ChatProjectUpdate) => Promise<void>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="eap_project-dialog" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{mode === "create" ? "新建项目" : "编辑项目"}</DialogTitle>
          <DialogDescription>
            将相关对话归类到一个项目中，并可配置对该项目内所有对话生效的专属指令。
          </DialogDescription>
        </DialogHeader>
        {open && (
          <ProjectDialogForm
            key={`${mode}:${project?.id ?? "new"}:${focusInstructions ? "inst" : "main"}`}
            mode={mode}
            project={project}
            focusInstructions={focusInstructions}
            onClose={() => onOpenChange(false)}
            onSave={onSave}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export function DeleteProjectDialog({
  project,
  onOpenChange,
  onConfirm,
}: {
  project: ChatProject | null;
  onOpenChange: (open: boolean) => void;
  onConfirm: (projectId: string) => Promise<void>;
}) {
  const [deleting, setDeleting] = useState(false);

  async function handleConfirm() {
    if (!project) return;
    setDeleting(true);
    try {
      await onConfirm(project.id);
      onOpenChange(false);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog open={Boolean(project)} onOpenChange={onOpenChange}>
      <DialogContent data-slot="eap_delete-project-dialog" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>删除项目「{project?.name}」？</DialogTitle>
          <DialogDescription>
            删除项目后，项目内的历史对话会自动保留在左侧普通对话列表中，不会丢失任何消息或附件；项目专属指令将被移除。
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={deleting}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={deleting}
            onClick={() => void handleConfirm()}
          >
            {deleting && <Loader2Icon className="size-3.5 animate-spin" />}
            确认删除项目
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
