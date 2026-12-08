import { Modal } from "@/components/layout/Modal";
import { Morph } from "@/components/ui/Morph";

/** Lookout's waiting state: a spinner over a title and a line on what's happening, then a progress bar if one is known. */
export function LoadingModal({ isOpen, title = "Processing...", message, progress, className }: {
  isOpen: boolean;
  title?: string;
  message?: string;
  progress?: number;
  className?: string;
}) {
  return (
    <Modal isOpen={isOpen} size="SMALL" className={className}>
      <div className="flex flex-col items-center text-center gap-4 p-8" role="status" aria-live="polite">
        <div aria-hidden className="size-8 rounded-full border-[3px] border-tint/15 border-t-accent animate-spin" />

        <div className="flex flex-col gap-1">
          <h1 className="text-base font-semibold">{title}</h1>
          { message && (
            <p className="text-sm text-muted"><Morph>{message}</Morph></p>
          ) }
        </div>

        { progress !== undefined && (
          <div className="flex items-center gap-3 w-full">
            <div className="flex-1 bg-sunken rounded-full h-1.5 overflow-hidden">
              <div
                className="bg-accent h-full rounded-full transition-[width] duration-300"
                style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
              />
            </div>
            <span className="text-xs text-faint tabular-nums w-9 text-right">{Math.round(progress)}%</span>
          </div>
        ) }
      </div>
    </Modal>
  );
}
