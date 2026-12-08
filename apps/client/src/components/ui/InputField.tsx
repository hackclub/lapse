import { PropsWithChildren, ReactNode } from "react";
import Icon from "@hackclub/icons";

import type { IconGlyph } from "@/common";

/** A labelled control, laid out like Lookout's forms: a 13px label, a line of muted help, then the control. */
export function InputField({ label, description, icon, children }: PropsWithChildren<{
  label: string,
  description: ReactNode,
  icon?: IconGlyph,
}>) {
  return (
    <div className="flex flex-col w-full gap-1.5">
      <div className="flex flex-col gap-0.5">
        <div className="flex items-center gap-1.5">
          {icon && <Icon glyph={icon} size={18} className="text-muted shrink-0" />}
          <label className="text-[13px] font-semibold wrap-break-word">{label}</label>
        </div>
        {description && <p className="text-xs text-muted leading-relaxed">{description}</p>}
      </div>
      {children}
    </div>
  );
}
