import type { ButtonHTMLAttributes, ReactNode } from "react";
import clsx from "clsx";
import Icon from "@hackclub/icons";

import type { IconGlyph } from "@/common";

/** Small, admin-panel-styled building blocks for the Flags tab. */

export function AdminButton({ children, icon, primary, danger, className, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & {
  icon?: IconGlyph;
  primary?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      {...props}
      className={clsx(
        "flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[9px] px-3 text-sm font-bold outline-none",
        "transition-[transform,filter,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] active:scale-[0.97]",
        "hover:brightness-125 focus-visible:ring-2 focus-visible:ring-red/50 disabled:cursor-not-allowed disabled:opacity-50",
        primary ? "admin-primary text-white" : "admin-control",
        danger && !primary ? "text-red" : !primary && "text-smoke",
        className
      )}
    >
      {icon && <Icon glyph={icon} size={18} aria-hidden />}
      {children}
    </button>
  );
}

export function Field({ label, hint, children, className }: {
  label: string;
  hint?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={clsx("flex min-w-0 flex-col gap-1.5", className)}>
      <span className="text-xs font-bold uppercase tracking-wide text-muted">{label}</span>
      {children}
      {hint && <span className="text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function TextBox({ value, onChange, placeholder, mono, disabled, type = "text", className, ariaLabel }: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  mono?: boolean;
  disabled?: boolean;
  type?: "text" | "number" | "date";
  className?: string;
  ariaLabel?: string;
}) {
  return (
    <input
      type={type}
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      placeholder={placeholder}
      onChange={e => onChange(e.target.value)}
      className={clsx(
        "admin-field h-9 min-w-0 rounded-[9px] px-3 text-sm text-white outline-none placeholder:text-muted/70 disabled:opacity-60",
        mono && "font-mono text-[13px]",
        className
      )}
    />
  );
}

export function TextArea({ value, onChange, placeholder, rows = 3 }: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
}) {
  return (
    <textarea
      value={value}
      rows={rows}
      placeholder={placeholder}
      onChange={e => onChange(e.target.value)}
      className="admin-field min-w-0 resize-y rounded-[9px] px-3 py-2 text-sm text-white outline-none placeholder:text-muted/70"
    />
  );
}

export function Select<T extends string>({ value, onChange, options, className, ariaLabel, disabled }: {
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: string }[];
  className?: string;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      aria-label={ariaLabel}
      onChange={e => onChange(e.target.value as T)}
      className={clsx("admin-field h-9 min-w-0 cursor-pointer rounded-[9px] px-2.5 text-sm text-white outline-none disabled:opacity-60", className)}
    >
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  );
}

export function Switch({ checked, onChange, label, disabled }: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={e => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={clsx(
        "relative h-6 w-10 shrink-0 cursor-pointer rounded-full outline-none transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-red/50",
        "disabled:cursor-not-allowed disabled:opacity-50",
        checked ? "bg-green" : "admin-field"
      )}
    >
      <span className={clsx(
        "absolute top-1 left-1 size-4 rounded-full bg-white shadow transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)]",
        checked && "translate-x-4"
      )} />
    </button>
  );
}

export type PillTone = "on" | "off" | "warn" | "info" | "muted";

export function Pill({ children, tone }: { children: ReactNode; tone: PillTone }) {
  return (
    <span className={clsx(
      "inline-flex h-5 shrink-0 items-center rounded-full px-2 text-xs font-bold whitespace-nowrap",
      tone === "on" && "bg-green/15 text-green",
      tone === "off" && "bg-white/[0.06] text-muted",
      tone === "warn" && "bg-orange/15 text-orange",
      tone === "info" && "bg-blue/15 text-cyan",
      tone === "muted" && "bg-white/[0.04] text-muted"
    )}>
      {children}
    </span>
  );
}

export function SectionTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h3 className="text-sm font-bold text-white">{children}</h3>
      {action}
    </div>
  );
}

export function ErrorNote({ error }: { error: string | null }) {
  if (!error)
    return null;

  return (
    <p role="alert" className="rounded-[9px] bg-red/10 px-3 py-2 text-sm text-red">{error}</p>
  );
}

export function percent(value: number, digits = 1): string {
  return `${(value * 100).toFixed(digits).replace(/\.0+$/, "")}%`;
}
