import type { FC } from "react";

/**
 * EAP brand mark: the blue-jay mascot shipped as a raster asset
 * (`public/brand-mark.png`, 256px, transparent background). The component keeps a
 * single call site so the lockup spacing stays in one place and the image stays
 * decorative — the wordmark next to it carries the product name.
 */
export const BrandMark: FC<{ className?: string }> = ({ className }) => (
  <img src="/brand-mark.png" alt="" aria-hidden="true" draggable={false} className={className} />
);

BrandMark.displayName = "BrandMark";
