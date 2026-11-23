import { createContext, useContext } from "react";
import type { ChatProject, Session } from "@/api";

export type SessionOrganizationValue = {
  projects: ChatProject[];
  sessions: Session[];
  activeSessionId: string | null;
  viewingProjectId: string | null;
  creatingProject?: boolean;
  viewingScheduledTasks: boolean;
  scheduledTasksUnreadCount: number;
  hasMoreSessions: boolean;
  loadingMoreSessions: boolean;
  onLoadMoreSessions: () => Promise<void>;
  onSearchSessions: (query: string) => void;
  onSelectProject: (projectId: string) => void;
  onOpenScheduledTasks: () => void;
  onSelectSession: (sessionId: string) => void;
  onOpenCreateProject: () => void;
  onOpenEditProject: (project: ChatProject, focusInstructions?: boolean) => void;
  onRenameProject?: (projectId: string, name: string) => Promise<void>;
  onRequestDeleteProject: (project: ChatProject) => void;
  onTogglePinSession: (sessionId: string, pinned: boolean) => Promise<void>;
  onMoveSessionToProject: (sessionId: string, projectId: string | null) => Promise<void>;
  onRenameSession: (sessionId: string, title: string) => Promise<void>;
  onArchiveSession: (sessionId: string) => Promise<void>;
  onDeleteSession: (sessionId: string) => Promise<void>;
};

const SessionOrganizationContext = createContext<SessionOrganizationValue | null>(null);

export const SessionOrganizationProvider = SessionOrganizationContext.Provider;

// eslint-disable-next-line react-refresh/only-export-components
export function useSessionOrganization(): SessionOrganizationValue | null {
  return useContext(SessionOrganizationContext);
}
