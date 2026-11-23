import type { ReactNode } from "react";
import { FolderIcon } from "lucide-react";
import type { ProjectIcon } from "@/api";
import { cn } from "@/lib/utils";

/**
 * 彩色像素/拟物贴纸 SVG 渲染器（32×32 viewBox）。
 */
export function ProjectStickerSvg({
  icon,
  className,
}: {
  icon?: ProjectIcon | string | null | undefined;
  className?: string | undefined;
}): ReactNode {
  const key = icon ?? "folder";
  switch (key) {
    case "croissant":
      // 金色像素风牛角包（复刻 Kimi 个人生活图标）
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M8 22C5.2 19.5 4.8 14.5 7.5 10.5C10.5 6.2 16.5 5 21.8 6.8C25.8 8.2 28 12.2 26.8 16.2C25.8 19.2 22.8 19.8 21 17.8C19.8 16.4 18.8 14.2 16.2 14.5C13.8 14.8 12.8 17.4 13.8 19.6C14.8 21.8 13.5 24.5 11 24.5C9.8 24.5 8.8 23.2 8 22Z"
            fill="#F59E0B"
          />
          <path
            d="M9.5 11.5C12.2 7.8 17.5 6.8 21.5 8.4C18.5 9.2 14.2 11.2 12 14.8C10.5 17.2 10.8 20.2 12.2 22.4C9.5 21.2 7.2 15.2 9.5 11.5Z"
            fill="#FBBF24"
          />
          <path
            d="M12.5 8.8L15 13.5M18.5 7.8L18.2 13.2M9.2 14.5L13.5 16.2"
            stroke="#D97706"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M13 10.2C14.8 8.8 17.2 8.5 19.5 9.2"
            stroke="#FEF3C7"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );

    case "write":
      // 白色便签纸 + 橙黄色铅笔（复刻 Kimi 内容创作图标）
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect
            x="5"
            y="4"
            width="19"
            height="23"
            rx="3"
            fill="#FFFFFF"
            stroke="#CBD5E1"
            strokeWidth="1.8"
          />
          <line
            x1="9"
            y1="10"
            x2="19"
            y2="10"
            stroke="#94A3B8"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <line
            x1="9"
            y1="14.5"
            x2="17"
            y2="14.5"
            stroke="#94A3B8"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <line
            x1="9"
            y1="19"
            x2="14"
            y2="19"
            stroke="#CBD5E1"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M17.5 22.5L25.5 14.5L28.5 17.5L20.5 25.5L16.5 26.5L17.5 22.5Z"
            fill="#F59E0B"
            stroke="#D97706"
            strokeWidth="1.2"
            strokeLinejoin="round"
          />
          <path d="M24.5 15.5L27.5 18.5" stroke="#FDE68A" strokeWidth="1.4" />
        </svg>
      );

    case "book":
      // 立体天蓝教程书本（复刻 Kimi 学习研究图标）
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect x="6" y="4" width="20" height="24" rx="3.5" fill="#3B82F6" />
          <path
            d="M6 7.5C6 5.57 7.57 4 9.5 4H10.5V28H9.5C7.57 28 6 26.43 6 24.5V7.5Z"
            fill="#2563EB"
          />
          <rect x="9" y="22.5" width="15" height="3.2" rx="1.5" fill="#EFF6FF" />
          <rect x="13" y="8.5" width="9" height="2.4" rx="1.2" fill="#BFDBFE" />
          <rect x="13" y="12.5" width="6.5" height="2.2" rx="1.1" fill="#93C5FD" />
        </svg>
      );

    case "briefcase":
    case "computer":
      // 复古银灰台式电脑（复刻 Kimi 工作项目图标）
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect
            x="5"
            y="5"
            width="22"
            height="16"
            rx="3"
            fill="#E2E8F0"
            stroke="#94A3B8"
            strokeWidth="1.6"
          />
          <rect x="8" y="8" width="16" height="10" rx="1.5" fill="#38BDF8" />
          <path d="M9 16L13 11L17 14L20 10L23 16H9Z" fill="#BAE6FD" opacity="0.75" />
          <path
            d="M4 24.5L6.5 21H25.5L28 24.5C28.5 25.2 28 26.5 27 26.5H5C4 26.5 3.5 25.2 4 24.5Z"
            fill="#CBD5E1"
            stroke="#94A3B8"
            strokeWidth="1.4"
          />
          <line
            x1="9"
            y1="24"
            x2="23"
            y2="24"
            stroke="#64748B"
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </svg>
      );

    case "code":
    case "terminal":
      // 翠绿圆角像素终端 [>_]（复刻 Kimi 代码开发图标）
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect x="4.5" y="5.5" width="23" height="21" rx="4.5" fill="#22C55E" />
          <rect x="4.5" y="5.5" width="23" height="5" rx="2.5" fill="#16A34A" />
          <path
            d="M10 14L14 17.5L10 21"
            stroke="#FFFFFF"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <line
            x1="16.5"
            y1="21"
            x2="21.5"
            y2="21"
            stroke="#DCFCE7"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      );

    case "chart":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect
            x="4"
            y="4"
            width="24"
            height="24"
            rx="5"
            fill="#F5F3FF"
            stroke="#C4B5FD"
            strokeWidth="1.5"
          />
          <rect x="8.5" y="16" width="3.8" height="8" rx="1.5" fill="#60A5FA" />
          <rect x="14.1" y="10.5" width="3.8" height="13.5" rx="1.5" fill="#8B5CF6" />
          <rect x="19.7" y="13" width="3.8" height="11" rx="1.5" fill="#34D399" />
        </svg>
      );

    case "rocket":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M18.5 5.5C22.5 5.5 26.5 9.5 26.5 13.5C26.5 18 21 22.5 15.5 24.5L7.5 16.5C9.5 11 14 5.5 18.5 5.5Z"
            fill="#F43F5E"
          />
          <circle cx="19" cy="13" r="3" fill="#EFF6FF" stroke="#FDA4AF" strokeWidth="1.5" />
          <path d="M7.5 24.5C6 23 6 20 8.5 19.5L12.5 23.5C12 26 9 26 7.5 24.5Z" fill="#FB923C" />
        </svg>
      );

    case "shield":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M16 4L26 8V15.5C26 21.8 21.6 26.8 16 28.5C10.4 26.8 6 21.8 6 15.5V8L16 4Z"
            fill="#3B82F6"
          />
          <path d="M16 4V28.5C21.6 26.8 26 21.8 26 15.5V8L16 4Z" fill="#2563EB" />
          <path
            d="M12 16.2L14.8 19L20.5 13.2"
            stroke="#FFFFFF"
            strokeWidth="2.3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "sparkles":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M16 4L18.8 12.2L27 15L18.8 17.8L16 26L13.2 17.8L5 15L13.2 12.2L16 4Z"
            fill="#F59E0B"
          />
          <path
            d="M24.5 4.5L25.5 7.5L28.5 8.5L25.5 9.5L24.5 12.5L23.5 9.5L20.5 8.5L23.5 7.5L24.5 4.5Z"
            fill="#8B5CF6"
          />
        </svg>
      );

    case "robot":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <line
            x1="16"
            y1="4"
            x2="16"
            y2="8"
            stroke="#64748B"
            strokeWidth="2.2"
            strokeLinecap="round"
          />
          <circle cx="16" cy="4" r="2" fill="#F43F5E" />
          <rect
            x="6"
            y="8"
            width="20"
            height="17"
            rx="4.5"
            fill="#93C5FD"
            stroke="#3B82F6"
            strokeWidth="1.6"
          />
          <circle cx="12" cy="15.5" r="2.2" fill="#1E3A8A" />
          <circle cx="20" cy="15.5" r="2.2" fill="#1E3A8A" />
          <rect x="11.5" y="20.5" width="9" height="2" rx="1" fill="#EFF6FF" />
        </svg>
      );

    case "coin":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <circle cx="16" cy="16" r="11.5" fill="#F59E0B" />
          <circle cx="16" cy="16" r="8.5" fill="#FBBF24" stroke="#FEF3C7" strokeWidth="1.4" />
          <rect x="14.5" y="11" width="3" height="10" rx="1.2" fill="#B45309" />
        </svg>
      );

    case "herb":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M16 26V14M16 19C16 13 21 8 26.5 8C26.5 14 22 19 16 19ZM16 22C16 16.5 11.5 12 6 12C6 17.5 10.5 22 16 22Z"
            fill="#22C55E"
            stroke="#15803D"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "graduation":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path d="M16 6L28 12L16 18L4 12L16 6Z" fill="#334155" />
          <path d="M9 15.5V22C9 24.2 12.1 26 16 26C19.9 26 23 24.2 23 22V15.5" fill="#475569" />
          <path d="M25.5 13.5V22" stroke="#F59E0B" strokeWidth="2.2" strokeLinecap="round" />
        </svg>
      );

    case "lab":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M12.5 5H19.5M14 5V12.5L7.5 23.5C6.7 24.9 7.7 26.5 9.3 26.5H22.7C24.3 26.5 25.3 24.9 24.5 23.5L18 12.5V5"
            stroke="#64748B"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M9.5 20.5H22.5L24 23.5C24.3 24.5 23.6 25.5 22.5 25.5H9.5C8.4 25.5 7.7 24.5 8 23.5L9.5 20.5Z"
            fill="#38BDF8"
          />
        </svg>
      );

    case "joystick":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect x="6" y="20" width="20" height="6.5" rx="3" fill="#334155" />
          <line x1="16" y1="12" x2="16" y2="20" stroke="#94A3B8" strokeWidth="2.8" />
          <circle cx="16" cy="9.5" r="4.8" fill="#EF4444" />
          <circle cx="14.5" cy="8" r="1.4" fill="#FCA5A5" />
        </svg>
      );

    case "search":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <circle cx="14.5" cy="14.5" r="7.5" fill="#DBEAFE" stroke="#3B82F6" strokeWidth="2.4" />
          <line
            x1="20.2"
            y1="20.2"
            x2="26"
            y2="26"
            stroke="#1D4ED8"
            strokeWidth="3"
            strokeLinecap="round"
          />
        </svg>
      );

    case "verified":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <circle cx="16" cy="16" r="11" fill="#2563EB" />
          <path
            d="M11.5 16.2L14.5 19.2L20.8 12.8"
            stroke="#FFFFFF"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "money":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M12.5 6.5L16 10L19.5 6.5M9 19C9 14 12 10.5 16 10.5C20 10.5 23 14 23 19C23 23.5 20.2 26.5 16 26.5C11.8 26.5 9 23.5 9 19Z"
            fill="#F59E0B"
            stroke="#D97706"
            strokeWidth="1.6"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M16 14.5V22.5M14 16.5H17.5C18.3 16.5 18.3 18.5 17.5 18.5H14.5C13.7 18.5 13.7 20.5 14.5 20.5H18"
            stroke="#FEF3C7"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );

    case "rainbow":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M5 23C5 14.7 10 9 16 9C22 9 27 14.7 27 23"
            stroke="#EF4444"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <path
            d="M8 23C8 16.5 11.6 12 16 12C20.4 12 24 16.5 24 23"
            stroke="#F59E0B"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
          <path
            d="M11 23C11 18.2 13.2 15 16 15C18.8 15 21 18.2 21 23"
            stroke="#3B82F6"
            strokeWidth="2.6"
            strokeLinecap="round"
          />
        </svg>
      );

    case "news":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect
            x="5"
            y="6"
            width="22"
            height="20"
            rx="3"
            fill="#F8FAFC"
            stroke="#94A3B8"
            strokeWidth="1.8"
          />
          <rect x="8.5" y="10" width="7" height="6" rx="1" fill="#3B82F6" />
          <line
            x1="18"
            y1="11"
            x2="23"
            y2="11"
            stroke="#64748B"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <line
            x1="18"
            y1="15"
            x2="23"
            y2="15"
            stroke="#64748B"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <line
            x1="8.5"
            y1="20"
            x2="23"
            y2="20"
            stroke="#94A3B8"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );

    case "lightning":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M18 4L7.5 17.5H15.5L14 28L24.5 14.5H16.5L18 4Z"
            fill="#FBBF24"
            stroke="#F59E0B"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </svg>
      );

    case "trophy":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M10 6H22V14C22 17.3 19.3 20 16 20C12.7 20 10 17.3 10 14V6Z"
            fill="#FBBF24"
            stroke="#D97706"
            strokeWidth="1.6"
          />
          <path
            d="M10 8H6.5V12C6.5 14 8 15.5 10 15.5M22 8H25.5V12C25.5 14 24 15.5 22 15.5M16 20V25M11.5 25.5H20.5"
            stroke="#D97706"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      );

    case "target":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <circle cx="16" cy="16" r="11" fill="#EF4444" />
          <circle cx="16" cy="16" r="7.2" fill="#FFFFFF" />
          <circle cx="16" cy="16" r="3.6" fill="#EF4444" />
        </svg>
      );

    case "heart":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M16 26.5C16 26.5 5.5 19.8 5.5 12.2C5.5 8.8 8.2 6.2 11.4 6.2C13.4 6.2 15.1 7.2 16 8.8C16.9 7.2 18.6 6.2 20.6 6.2C23.8 6.2 26.5 8.8 26.5 12.2C26.5 19.8 16 26.5 16 26.5Z"
            fill="#F43F5E"
          />
        </svg>
      );

    case "globe":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <circle cx="16" cy="16" r="11" fill="#38BDF8" />
          <path
            d="M10 9.5C12 10.5 13.5 12.5 12.5 15C11.5 17.5 9 18 9.5 21.5M20.5 8.5C19 11 21 13.5 22.5 15.5C24 17.5 22 21.5 19.5 23.5"
            stroke="#22C55E"
            strokeWidth="3.2"
            strokeLinecap="round"
          />
        </svg>
      );

    case "camera":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect x="4.5" y="8.5" width="23" height="17" rx="3.5" fill="#475569" />
          <path d="M11 8.5L12.8 6H19.2L21 8.5H11Z" fill="#64748B" />
          <circle cx="16" cy="17" r="5" fill="#38BDF8" stroke="#E2E8F0" strokeWidth="2" />
        </svg>
      );

    case "music":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <rect
            x="5"
            y="6"
            width="22"
            height="20"
            rx="3.5"
            fill="#FFFFFF"
            stroke="#334155"
            strokeWidth="1.8"
          />
          <rect x="9.5" y="6" width="3.2" height="12" rx="1" fill="#1E293B" />
          <rect x="14.5" y="6" width="3.2" height="12" rx="1" fill="#1E293B" />
          <rect x="19.5" y="6" width="3.2" height="12" rx="1" fill="#1E293B" />
        </svg>
      );

    case "coffee":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path d="M7 11H21V19C21 22.9 17.9 26 14 26C10.1 26 7 22.9 7 19V11Z" fill="#D97706" />
          <path
            d="M21 13H23.5C25.2 13 26.5 14.3 26.5 16C26.5 17.7 25.2 19 23.5 19H21"
            stroke="#D97706"
            strokeWidth="2.2"
          />
          <path
            d="M11.5 6.5V8.5M16.5 6.5V8.5"
            stroke="#94A3B8"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      );

    case "lightbulb":
      return (
        <svg viewBox="0 0 32 32" fill="none" className={cn("size-5 shrink-0", className)}>
          <path
            d="M16 5.5C11.3 5.5 7.5 9.2 7.5 13.8C7.5 16.8 9.2 19.4 11.8 20.8L12.5 23.5H19.5L20.2 20.8C22.8 19.4 24.5 16.8 24.5 13.8C24.5 9.2 20.7 5.5 16 5.5Z"
            fill="#FACC15"
          />
          <rect x="12.5" y="23.5" width="7" height="3.2" rx="1.5" fill="#64748B" />
        </svg>
      );

    case "folder":
    default:
      return <FolderIcon className={cn("text-muted-foreground size-4 shrink-0", className)} />;
  }
}

/**
 * 1:1 复刻 Kimi 纯白线条文件夹卡片（210×183 比例）：
 * - 左上角平滑斜切顶耳 + 1.5px 柔和浅灰描边 + 底部叠层厚度边
 * - 中上部横向浅灰内袋折线
 * - 左下角浅灰压印 "AI" 水印（替代原版 KIMI）
 * - 右下角可放置 "+" 号（新建空白档）或彩色像素/立体贴纸图标
 */
export function KimiFolderCardGraphic({
  icon,
  isBlankPlus = false,
  className,
}: {
  icon?: ProjectIcon | string | null | undefined;
  isBlankPlus?: boolean | undefined;
  className?: string | undefined;
}) {
  const showSticker = !isBlankPlus && icon && icon !== "folder";

  return (
    <div className={cn("relative aspect-[210/183] w-[160px] select-none", className)}>
      <svg
        viewBox="0 0 210 183"
        fill="none"
        className="size-full overflow-visible drop-shadow-[0_2px_6px_rgba(15,23,42,0.03)]"
      >
        {/* 底部轻微叠层厚度衬底 */}
        <path
          d="M 25 10 H 77 C 85 10 90 13 95 20 L 101 28 C 105 33 110 35 118 35 H 185 C 197 35 205 43 205 55 V 157 C 205 169 197 177 185 177 H 25 C 13 177 5 169 5 157 V 30 C 5 18 13 10 25 10 Z"
          className="fill-[#F5F6F8] stroke-[#DFE2E8] dark:fill-[#1D1E22] dark:stroke-[#32343C]"
          strokeWidth="1.6"
        />
        {/* 主白底文件夹前盖 */}
        <path
          d="M 24 4 H 77 C 85 4 90 7 95 14 L 101 22 C 105 27 110 29 118 29 H 186 C 198 29 206 37 206 49 V 152 C 206 164 198 172 186 172 H 24 C 12 172 4 164 4 152 V 24 C 4 12 12 4 24 4 Z"
          className="fill-white stroke-[#E1E3E8] dark:fill-[#24252A] dark:stroke-[#3A3C46]"
          strokeWidth="2"
        />
        {/* 中上部横向内袋折线 */}
        <line
          x1="23"
          y1="66"
          x2="187"
          y2="66"
          className="stroke-[#ECEEF2] dark:stroke-[#32343D]"
          strokeWidth="2.8"
          strokeLinecap="round"
        />
        {/* 左下角浅色压印水印 "AI" */}
        <text
          x="22"
          y="153"
          className="fill-[#F1F2F5] dark:fill-[#2E3038] select-none"
          fontFamily="Inter, system-ui, -apple-system, sans-serif"
          fontSize="36"
          fontWeight="800"
          letterSpacing="2"
        >
          AI
        </text>
        {/* 右下角空白档 "+" 指示符 */}
        {isBlankPlus && (
          <g
            className="stroke-[#A6AAB4] dark:stroke-[#6E727E]"
            strokeWidth="3"
            strokeLinecap="round"
          >
            <line x1="164" y1="120" x2="164" y2="152" />
            <line x1="148" y1="136" x2="180" y2="136" />
          </g>
        )}
      </svg>

      {/* 右下角彩色像素/立体贴纸图标 */}
      {showSticker && (
        <div className="pointer-events-none absolute right-[13.5%] bottom-[13.5%] flex size-[23%] items-center justify-center">
          <ProjectStickerSvg icon={icon} className="size-full" />
        </div>
      )}
    </div>
  );
}
