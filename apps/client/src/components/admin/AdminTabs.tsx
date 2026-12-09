import { useCallback, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import clsx from "clsx";
import Icon from "@hackclub/icons";
import { motion, useReducedMotion } from "motion/react";

import type { IconGlyph } from "@/common";

export type AdminTab<T extends string> = {
  id: T;
  label: string;
  icon: IconGlyph;
};

/** Arrives in about a fifth of a second with only a trace of give, so a switch never feels like waiting. */
const TAB_SPRING = { type: "spring", visualDuration: 0.2, bounce: 0.06 } as const;

type Slot = { x: number; width: number };

/**
 * Folder tabs: the selected one is cut from the same material as the panel beneath it and flows into its top edge
 * through two concave feet; the rest are soft pills resting just above that edge. The selected shape is a single
 * element that glides between tabs, so a switch reads as one physical tab moving rather than two states swapping.
 */
export function AdminTabs<T extends string>({ tabs, active, onChange }: {
  tabs: readonly AdminTab<T>[];
  active: T;
  onChange: (tab: T) => void;
}) {
  const reduceMotion = useReducedMotion();
  const rowRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef(new Map<T, HTMLButtonElement>());
  const [slot, setSlot] = useState<Slot | null>(null);

  const measure = useCallback(() => {
    const tab = tabRefs.current.get(active);
    if (tab)
      setSlot({ x: tab.offsetLeft, width: tab.offsetWidth });
  }, [active]);

  useLayoutEffect(() => {
    measure();

    const tab = tabRefs.current.get(active);
    tab?.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "nearest", inline: "nearest" });
  }, [measure, active, reduceMotion]);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row)
      return;

    const observer = new ResizeObserver(() => measure());
    observer.observe(row);
    return () => observer.disconnect();
  }, [measure]);

  function focusTab(index: number) {
    const tab = tabs[(index + tabs.length) % tabs.length];
    tabRefs.current.get(tab.id)?.focus();
    onChange(tab.id);
  }

  function handleKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const index = tabs.findIndex(tab => tab.id === active);

    if (e.key === "ArrowRight")
      focusTab(index + 1);
    else if (e.key === "ArrowLeft")
      focusTab(index - 1);
    else if (e.key === "Home")
      focusTab(0);
    else if (e.key === "End")
      focusTab(tabs.length - 1);
    else
      return;

    e.preventDefault();
  }

  return (
    <div
      ref={rowRef}
      role="tablist"
      aria-label="Admin sections"
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="admin-tabs relative flex min-w-0 flex-1 items-end gap-1 overflow-x-auto px-4 pt-1.5 2xl:gap-1.5"
    >
      {slot && (
        <motion.div
          aria-hidden
          className="admin-folder-tab pointer-events-none absolute top-0 bottom-0 left-0"
          initial={false}
          animate={{ x: slot.x, width: slot.width }}
          transition={reduceMotion ? { duration: 0 } : TAB_SPRING}
        >
          <FolderFoot side="left" />
          <FolderFoot side="right" />
        </motion.div>
      )}

      {tabs.map(tab => {
        const selected = tab.id === active;

        return (
          <button
            key={tab.id}
            ref={el => {
              if (el)
                tabRefs.current.set(tab.id, el);
              else
                tabRefs.current.delete(tab.id);
            }}
            role="tab"
            type="button"
            aria-selected={selected}
            aria-controls="admin-panel"
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            className={clsx(
              "group relative mb-1.5 flex h-7 shrink-0 cursor-pointer items-center gap-2 rounded-[9px] pr-3.5 pl-3 text-sm font-bold outline-none 2xl:pr-4 2xl:pl-3.5",
              "transition-[color,background-color,transform] duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]",
              "focus-visible:ring-2 focus-visible:ring-red/50",
              selected
                ? "bg-transparent text-white"
                : "bg-transparent text-muted hover:bg-white/[0.055] hover:text-smoke"
            )}
          >
            <Icon
              glyph={tab.icon}
              size={18}
              aria-hidden
              className={clsx("relative transition-colors duration-200", selected ? "text-white" : "text-muted group-hover:text-smoke")}
            />

            <span className="whitespace-nowrap">{tab.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Positioned 13px out rather than 12 because an absolute child is placed from the tab's padding edge, which sits
 * inside its 1px border - at 12 the curve would start a pixel right of the side it continues.
 *
 * The concave curve where the selected tab's side meets the panel's top edge. The stroke continues the tab's 1px
 * border (inside the tab's box) and lands on the panel's border, which the tab row overlaps by exactly 1px.
 */
function FolderFoot({ side }: { side: "left" | "right" }) {
  return (
    <svg
      width="13"
      height="12"
      viewBox="0 0 13 12"
      className={clsx("absolute bottom-0", side === "left" ? "-left-[13px]" : "-right-[13px] -scale-x-100")}
    >
      <path d="M0 12 L0 11.5 A12.5 11.5 0 0 0 12.5 0 L13 0 L13 12 Z" fill="var(--admin-panel)" />
      <path d="M0 11.5 A12.5 11.5 0 0 0 12.5 0" fill="none" stroke="var(--admin-line)" strokeWidth="1" />
    </svg>
  );
}
