import {
  BarChart3Icon,
  BookOpenIcon,
  BriefcaseIcon,
  Code2Icon,
  FolderIcon,
  RocketIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import type { ProjectIcon } from "@/api";

export function ProjectIconView({
  icon,
  className,
}: {
  icon?: ProjectIcon | null | undefined;
  className?: string | undefined;
}) {
  switch (icon) {
    case "briefcase":
      return <BriefcaseIcon className={className} />;
    case "code":
      return <Code2Icon className={className} />;
    case "chart":
      return <BarChart3Icon className={className} />;
    case "book":
      return <BookOpenIcon className={className} />;
    case "rocket":
      return <RocketIcon className={className} />;
    case "shield":
      return <ShieldCheckIcon className={className} />;
    case "sparkles":
      return <SparklesIcon className={className} />;
    case "folder":
    default:
      return <FolderIcon className={className} />;
  }
}
