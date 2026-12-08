import clsx from "clsx";
import { JSX, PropsWithChildren, type MouseEvent } from "react";
import Icon from "@hackclub/icons";

import type { IconGlyph } from "@/common";
import { navigateTo } from "@/navigation";
import { Morph } from "@/components/ui/Morph";
import { useRouter } from "next/router";

export type ButtonKind =
  "primary" |
  "regular" |
  "destructive" |
  "error";

export function Button({ children, kind, disabled, onClick, href, className, icon, title, morph = true }: PropsWithChildren<
  {
    kind?: ButtonKind,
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
      className={clsx(
        "flex items-center gap-2 justify-center rounded-lg h-11 border font-semibold text-nowrap flex-nowrap",
        children ? "px-6" : "w-11",
        "transition-[background-color,border-color,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)]",
        (kind == "primary") && "bg-red border-transparent text-white",
        (kind == "regular") && "bg-surface border-line text-fg",
        (kind == "destructive") && "bg-surface border-red text-red",
        (kind == "error") && "border-red text-red",
        (kind == "error" && disabled) && "border-line",
        disabled
          ? "cursor-not-allowed opacity-60"
          : clsx(
            "cursor-pointer active:scale-[0.97]",
            (kind == "primary") && "hover:bg-[color-mix(in_oklab,var(--color-red)_88%,black)]",
            (kind == "regular") && "hover:bg-surface-hover hover:border-line-strong",
            (kind == "destructive" || kind == "error") && "hover:bg-red/10"
          ),
        className
      )}
    >
      { icon &&
        (
          typeof icon === "string"
            ? <Icon glyph={icon} width={children ? 20 : 36} height={children ? 20 : 36} />
            : icon
        )
      }
      {morph && typeof children === "string" ? <Morph>{children}</Morph> : children}
    </button>
  );
}