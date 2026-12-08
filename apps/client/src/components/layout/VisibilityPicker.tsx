import Icon from "@hackclub/icons";
import clsx from "clsx";
import type { TimelapseVisibility } from "@hackclub/lapse-api";

import type { IconGlyph } from "@/common";

/** One of two choice cards. Selection reads the way Lookout marks it: an accent ring and a faint accent wash. */
function VisibilityOption({ icon, title, description, selected, onClick, compact }: {
  icon: IconGlyph;
  title: string;
  description: string;
  selected: boolean;
  onClick: () => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onClick}
      className={clsx(
        "flex flex-1 min-w-0 items-center text-left cursor-pointer rounded-xl border",
        "transition-[background-color,border-color,box-shadow,scale] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.98]",
        "focus-visible:outline-2 focus-visible:outline-accent focus-visible:outline-offset-1",
        compact ? "gap-2.5 p-2.5" : "gap-3 p-3.5",
        selected
          ? "border-accent bg-accent/10 shadow-[inset_0_0_0_1px_var(--ui-accent)]"
          : "border-line bg-surface hover:bg-surface-hover hover:border-line-strong"
      )}
    >
      <div className={clsx(
        "flex shrink-0 items-center justify-center rounded-lg transition-colors",
        compact ? "size-8" : "size-10",
        selected ? "bg-accent text-white" : "bg-tint/10 text-muted"
      )}>
        <Icon glyph={icon} size={compact ? 20 : 26} />
      </div>

      <div className="flex flex-col min-w-0">
        <span className={clsx("font-semibold", compact ? "text-xs" : "text-[13px]")}>{title}</span>
        <span className={clsx("text-muted leading-snug", compact ? "text-[11px]" : "text-xs")}>{description}</span>
      </div>
    </button>
  );
}

export function VisibilityPicker({ value, onChange, compact }: {
  value: TimelapseVisibility | null;
  onChange: (visibility: TimelapseVisibility) => void;

  /** Tighter metrics, for the Lookout publish panel - a sheet has far less room than a page. */
  compact?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Visibility"
      className={clsx("flex w-full gap-2", compact ? "flex-row" : "flex-col sm:flex-row")}
    >
      <VisibilityOption
        icon="explore"
        title="Public"
        description="Make your timelapse visible to the world! Recommended!"
        selected={value === "PUBLIC"}
        onClick={() => onChange("PUBLIC")}
        compact={compact}
      />

      <VisibilityOption
        icon="private-fill"
        title="Unlisted"
        description="Only staff and people with the link will be able to access your timelapse."
        selected={value === "UNLISTED"}
        onClick={() => onChange("UNLISTED")}
        compact={compact}
      />
    </div>
  );
}
