import clsx from "clsx";
import { JSX, PropsWithChildren, type MouseEvent } from "react";
import Icon from "@hackclub/icons";

import type { IconGlyph } from "@/common";
import { navigateTo } from "@/navigation";
import { Morph } from "@/components/ui/Morph";
import { useRouter } from "next/router";

/**
 * Lookout's button variants. `regular` is its secondary, `destructive` an outlined danger for actions that delete
 * something, and `error` the outlined red used inside error notices. `warning`, `success` and `danger` are the solid
 * status fills its recorder uses for Pause, Resume and Stop.
 */
export type ButtonKind =
  "primary" |
  "regular" |
  "ghost" |
  "destructive" |
  "error" |
  "warning" |
  "success" |
  "danger";

/** Lookout's sizes: `sm` for dense rows and cards, `md` for dialogs, `lg` (the default) for a page's main actions. */
export type ButtonSize = "sm" | "md" | "lg";

export function buttonClasses({ kind = "regular", size = "lg", disabled = false, iconOnly = false }: {
  kind?: ButtonKind;
  size?: ButtonSize;
  disabled?: boolean;
  iconOnly?: boolean;
}) {
  return clsx(
    "flex items-center justify-center border font-semibold text-nowrap flex-nowrap select-none",
    "transition-[background-color,border-color,color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
    "focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1",
    size === "sm" && clsx("h-8 gap-1.5 rounded-lg text-xs", iconOnly ? "w-8" : "px-3"),
    size === "md" && clsx("h-9 gap-2 rounded-lg text-[13px]", iconOnly ? "w-9" : "px-4"),
    size === "lg" && clsx("h-11 gap-2 rounded-lg text-[15px]", iconOnly ? "w-11" : "px-6"),
    kind === "primary" && "bg-accent border-transparent text-white",
    kind === "regular" && "bg-surface border-line text-fg",
    kind === "ghost" && "bg-transparent border-transparent text-fg",
    kind === "destructive" && "bg-surface border-red text-red",
    kind === "error" && (disabled ? "border-line text-red" : "border-red text-red"),
    kind === "warning" && "bg-yellow border-transparent text-black",
    kind === "success" && "bg-green border-transparent text-white",
    kind === "danger" && "bg-red border-transparent text-white",
    disabled
      ? "cursor-not-allowed opacity-60"
      : clsx(
        "cursor-pointer active:scale-[0.96]",
        kind === "primary" && "hover:bg-accent-hover",
        kind === "regular" && "hover:bg-surface-hover hover:border-line-strong",
        kind === "ghost" && "hover:bg-tint/10",
        (kind === "destructive" || kind === "error") && "hover:bg-red/10",
        (kind === "warning" || kind === "success" || kind === "danger") && "hover:brightness-110"
      )
  );
}

export function Button({ children, kind, size, disabled, onClick, href, className, icon, title, morph = true }: PropsWithChildren<
  {
    kind?: ButtonKind,
    size?: ButtonSize,
    disabled?: boolean,
    className?: string,
    icon?: IconGlyph | JSX.Element,

    /** A tooltip for the button. Doubles as the accessible name for buttons that are nothing but an icon. */
    title?: string,

    /** Whether a plain-text label animates when it changes. On by default. */
    morph?: boolean
  } & (
    { href?: undefined, onClick: () => void } |
    { href: string, onClick?: undefined }
  )
>) {
  const router = useRouter();

  kind ??= "regular";
  size ??= "lg";

  const iconSize = children
    ? { sm: 16, md: 18, lg: 20 }[size]
    : { sm: 24, md: 26, lg: 36 }[size];

  function handleClick(e: MouseEvent) {
    if (disabled)
      return;

    if (href) {
      navigateTo(router, href, e);
      return;
    }

    onClick?.();
  }

  function handleAuxClick(e: MouseEvent) {
    if (!disabled && href && e.button === 1) {
      navigateTo(router, href, e);
    }
  }

  return (
    <button
      onClick={handleClick}
      onAuxClick={handleAuxClick}
      title={title}
      aria-label={!children ? title : undefined}
      disabled={disabled}
      className={clsx(buttonClasses({ kind, size, disabled, iconOnly: !children }), className)}
    >
      { icon &&
        (
          typeof icon === "string"
            ? <Icon glyph={icon} width={iconSize} height={iconSize} />
            : icon
        )
      }
      {morph && typeof children === "string" ? <Morph>{children}</Morph> : children}
    </button>
  );
}