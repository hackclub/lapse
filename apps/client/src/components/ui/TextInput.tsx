import { ChangeEvent, useState } from "react";
import clsx from "clsx";

import { InputField } from "@/components/ui/InputField";

type InputType = "text" | "password" | "secret";

import type { IconGlyph } from "@/common";

export function TextInput({ field, value, placeholder, maxLength, onBlur, onChange, type = "text", autoComplete, mono }: {
  field?: {
    label: string,
    description: string,
    icon?: IconGlyph,
  },
  value: string,
  placeholder?: string,
  maxLength?: number,
  onBlur?: () => void,
  onChange: (x: string) => void,
  type?: InputType,
  autoComplete?: string,
  mono?: boolean,
}) {
  const [isFocused, setIsFocused] = useState(false);

  function handleChange(ev: ChangeEvent<HTMLInputElement>) {
    if (!ev.target.reportValidity())
      return;

    onChange(ev.target.value);
  }

  function handleBlur() {
    setIsFocused(false);
    onBlur?.();
  }

  const isSecret = type === "password" || type === "secret";
  const isApiKey = type === "secret";

  const shouldMask = isSecret && !isFocused && !isApiKey;
  const displayValue = shouldMask ? "•".repeat(value.length) : value;
  const inputType = type === "secret" ? "text" : (type === "password" && !isFocused ? "password" : "text");

  const input = (
    <input
      onFocus={() => setIsFocused(true)}
      onBlur={handleBlur}
      className={clsx(
        "bg-surface border border-line hover:border-line-strong focus:border-line-strong outline-accent focus:outline-2 outline-offset-1 transition-[border-color,outline-color] rounded-lg px-3 py-2 w-full placeholder:text-faint",
        (isSecret || mono) && "font-mono text-[0.9em]"
      )}
      type={inputType}
      value={displayValue}
      maxLength={maxLength}
      onChange={handleChange}
      autoComplete={autoComplete ?? (type === "password" ? "new-password" : "off")}
      placeholder={placeholder}
    />
  );

  if (field) {
    return (
      <InputField label={field.label} description={field.description} icon={field.icon}>
        {input}
      </InputField>
    );
  }

  return input;
}