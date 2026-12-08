import { PropsWithChildren, ReactNode, useRef, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import Icon from "@hackclub/icons";

import type { IconGlyph } from "@/common";

export function Modal({ children, isOpen, className, size, onClose }: PropsWithChildren<{
  isOpen: boolean;
  className?: string;
  size?: "SMALL" | "REGULAR" | "LARGE" | "FULL";

  /** Called when the dimmed backdrop is clicked. Leave unset for modals that must not be dismissed this way. */
  onClose?: () => void;
}>) {
  size ??= "REGULAR";

  // Only a click that both starts and ends on the backdrop closes the modal - selecting text inside it and releasing
  // the mouse outside shouldn't.
  const pressedBackdrop = useRef(false);

  function handleMouseDown(e: MouseEvent<HTMLDivElement>) {
    pressedBackdrop.current = e.target === e.currentTarget;
  }

  function handleClick(e: MouseEvent<HTMLDivElement>) {
    if (onClose && pressedBackdrop.current && e.target === e.currentTarget)
      onClose();

    pressedBackdrop.current = false;
  }

  const modal = (
    <div role="dialog" onMouseDown={handleMouseDown} onClick={handleClick} className={clsx(
      "flex fixed w-screen h-[calc(100dvh-var(--titlebar-offset))] pt-6 sm:p-8 top-(--titlebar-offset) left-0 text-fg bg-backdrop justify-center items-end sm:items-center z-20 overflow-y-auto overscroll-contain",
      !isOpen && "hidden",
      className
    )}>
      <section className={clsx(
        // Lookout's Overlay panel: radius 14, a hairline border and a deep, soft shadow; it rises a few pixels into
        // place as it fades in, and closes instantly. On a phone it's a sheet along the bottom edge instead, clear of
        // the home indicator, where it can be reached with a thumb.
        "flex flex-col bg-panel text-fg border border-line max-h-full shadow-[0_24px_64px_var(--ui-shadow)]",
        "w-full rounded-t-[14px] border-b-0 pb-safe sm:rounded-[14px] sm:border-b sm:pb-0",
        isOpen && "animate-overlay-in",
        size !== "FULL" && "overflow-hidden",
        size === "FULL" && "overflow-y-auto",
        size == "SMALL"   && "sm:max-w-[26rem]",
        size == "REGULAR" && "sm:max-w-[36rem]",
        size == "LARGE"   && "sm:max-w-[48rem]"
      )}>
        <div aria-hidden className="sm:hidden mx-auto mt-2 -mb-1 h-1 w-9 shrink-0 rounded-full bg-tint/20" />
        {children}
      </section>
    </div>
  );

  if (typeof document === "undefined") return modal;
  return createPortal(modal, document.body);
}

export function ModalHeader({ icon, image, title, description, shortDescription, children, showCloseButton, onClose }: {
  icon?: IconGlyph;

  /** An image shown in place of `icon`, e.g. `/images/orpheus-cool.png`. */
  image?: string;
  title?: string;
  description?: string;
  shortDescription?: string;
  children?: ReactNode;
  showCloseButton?: boolean;
  onClose?: () => void;
}) {
  shortDescription ??= description;

  return (
    <header className="flex justify-between p-5 pb-2 sm:p-6 sm:pb-2">
      <div className="flex gap-3.5 flex-1 min-w-0">
        {
          image
            ? <img src={image} alt="" className="w-12 h-12 shrink-0 object-contain" />
            : icon && (
              <div className="flex shrink-0 items-center justify-center size-10 rounded-lg bg-surface text-muted">
                <Icon glyph={icon} size={26} />
              </div>
            )
        }

        <div className="flex flex-col flex-1 min-w-0 justify-center">
           { title && <h1 className="font-semibold text-base m-0 wrap-break-word">{title}</h1> }
           { description && <h2 className="hidden sm:block text-sm text-muted">{description}</h2> }
           { shortDescription && <h2 className="sm:hidden block text-sm text-muted">{shortDescription}</h2> }
           { children }
         </div>
      </div>

      {
        (showCloseButton && onClose) && (
          <div className="flex items-center ml-4">
            <ModalCloseButton onClick={onClose} />
          </div>
        )
      }
    </header>
  );
}

export function ModalCloseButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label="Close"
      title="Close"
      className="flex items-center justify-center size-8 rounded-lg text-muted cursor-pointer transition-[background-color,color,scale] duration-150 hover:bg-tint/10 hover:text-fg active:scale-[0.96]"
      onClick={onClick}
    >
      <Icon glyph="view-close" size={26} />
    </button>
  );
}

export function ModalContent({ children, className }: PropsWithChildren<{ className?: string }>) {
  return (
    <div className={clsx("flex flex-col p-5 pt-4 sm:p-6 sm:pt-4 overflow-y-auto overscroll-contain", className)}>
      {children}
    </div>
  );
}