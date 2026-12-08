import type { IconGlyph } from "@/common";
import { InputField } from "@/components/ui/InputField";

export function TextareaInput({ value, label, description, icon, maxLength, onChange, mono }: {
  label: string,
  description: string,
  icon?: IconGlyph,
  mono?: boolean,
  value: string,
  maxLength?: number,
  onChange: (x: string) => void
}) {
  return (
    <InputField
      label={label}
      description={description}
      icon={icon}
    >
      <textarea
        className={`bg-surface border border-line hover:border-line-strong focus:border-line-strong outline-accent focus:outline-2 outline-offset-1 transition-[border-color,outline-color] rounded-lg px-3 py-2 w-full placeholder:text-faint resize-none field-sizing-content ${mono ? "font-mono text-[0.9em]" : ""}`}
        value={value}
        maxLength={maxLength}
        onChange={ev => onChange(ev.target.value)}
      />
    </InputField>
  );
}