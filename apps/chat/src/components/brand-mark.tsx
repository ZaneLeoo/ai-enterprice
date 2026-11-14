import type { FC } from "react";

/**
 * EAP brand mark: a speech bubble with two text lines — "enterprise" plus "assistant".
 * Single-path geometry so it stays legible at 19px inside the sidebar tile and 16px
 * in a browser tab.
 */
export const BrandMark: FC<{ className?: string }> = ({ className }) => (
  <svg
    viewBox="0 0 32 32"
    fill="none"
    stroke="currentColor"
    strokeWidth={2.3}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className={className}
  >
    <path d="M11 6.5h10a3.5 3.5 0 0 1 3.5 3.5v6.5a3.5 3.5 0 0 1-3.5 3.5h-6.2l-4.6 3.4a.7.7 0 0 1-1.1-.57V20a3.5 3.5 0 0 1-2.6-3.39V10A3.5 3.5 0 0 1 11 6.5z" />
    <path d="M13.5 12h7M13.5 15.5h4.5" />
  </svg>
);

BrandMark.displayName = "BrandMark";
