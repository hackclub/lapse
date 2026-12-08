import clsx from "clsx";
import { PropsWithChildren } from "react";

export function Badge({ children, variant = "default", className }: PropsWithChildren<{
  variant?: "default" | "warning" | "success" | "error",
  className?: string
}>) {
  return (
    <span
      className={clsx(
        "inline-flex items-center px-3 py-1 rounded-full text-xs font-semibold shadow-[0_0_0_1px_rgb(0_0_0/0.1)]",
        variant === "default" && "bg-tint/20 text-fg",
        variant === "warning" && "bg-yellow text-black",
        variant === "success" && "bg-green text-white",
        variant === "error" && "bg-red text-white",
        className
      )}
    >
      {children}
    </span>
  );
}
