import type { ProjectIcon } from "@/api";
import { ProjectStickerSvg } from "./project-stickers";

export function ProjectIconView({
  icon,
  className,
}: {
  icon?: ProjectIcon | null | undefined;
  className?: string | undefined;
}) {
  return <ProjectStickerSvg icon={icon} className={className} />;
}
