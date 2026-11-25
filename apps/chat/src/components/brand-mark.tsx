import type { FC } from "react";

/**
 * 企好AI brand mark (`public/brand-mark.png`, synced from `assets/brand/logo.png` via `pnpm brand:sync`).
 * The component keeps a single call site so the lockup spacing stays in one place
 * and the image stays decorative — the wordmark next to it carries the product name.
 */
export const BrandMark: FC<{ className?: string }> = ({ className }) => (
  <img
    src={`${import.meta.env.BASE_URL}brand-mark.png`}
    alt=""
    aria-hidden="true"
    draggable={false}
    className={className}
  />
);

BrandMark.displayName = "BrandMark";
