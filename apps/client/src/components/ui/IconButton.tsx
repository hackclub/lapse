import clsx from "clsx";
import Icon from "@hackclub/icons";
import { useRouter } from "next/router";
import type { MouseEvent } from "react";

import type { IconGlyph } from "@/common";
import { navigateTo } from "@/navigation";

/**
 * Lookout's ghost icon button (its header's Settings and Start): 40×40, no fill until hovered, pressed in to 96%.
 * `title` is both the tooltip and the accessible name.
 */
export function IconButton({ glyph, title, size = 30, className, ...action }: {
  glyph: IconGlyph;
  title: string;
  size?: number;
  className?: string;
} & (
  { href: string, onClick?: undefined } |
  { href?: undefined, onClick: () => void }
)) {
  const router = useRouter();

  function handleClick(e: MouseEvent) {
    if (action.href)
      navigateTo(router, action.href, e);
    else
      action.onClick?.();
  }

  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={handleClick}
      onAuxClick={e => action.href && e.button === 1 && navigateTo(router, action.href, e)}
      className={clsx(
        "flex shrink-0 items-center justify-center size-10 rounded-lg text-fg cursor-pointer",
        "transition-[background-color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] hover:bg-tint/10 active:scale-[0.96]",
        "focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1",
        className
      )}
    >
      <Icon glyph={glyph} size={size} />
    </button>
  );
}
