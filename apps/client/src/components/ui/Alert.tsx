import clsx from "clsx";
import { PropsWithChildren } from "react";
import Icon from "@hackclub/icons";

import type { IconGlyph } from "@/common";

export type AlertVariant = "warning" | "error" | "info";

/**
 * A notice, drawn the way Lookout draws its own: errors as its red banner, everything else as a card with the icon in
 * a tinted tile beside the text.
 */
export function Alert({ children, variant, icon }: PropsWithChildren<{
  variant: AlertVariant,
  icon: IconGlyph
}>) {
  return (
    <div className={clsx(
      "flex items-center gap-3 p-4 rounded-xl border text-sm",
      variant === "error" ? "bg-red/15 border-red text-red" : "bg-surface border-line text-fg"
    )}>
      <div className={clsx(
        "shrink-0 flex items-center justify-center size-8 rounded-lg",
        variant === "warning" && "bg-yellow/15 text-yellow",
        variant === "error" && "bg-red/15 text-red",
        variant === "info" && "bg-tint/10 text-muted"
      )}>
        <Icon glyph={icon} size={22} />
      </div>

      <div className="min-w-0">
        {children}
      </div>
    </div>
  );
}
