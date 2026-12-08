import Icon from "@hackclub/icons";

import { Modal, ModalHeader } from "@/components/layout/Modal";
import { Morph } from "@/components/ui/Morph";

export function LoadingModal({ isOpen, title = "Processing...", message, progress, className }: {
  isOpen: boolean;
  title?: string;
  message?: string;
  progress?: number;
  className?: string;
}) {
  return (
    <Modal isOpen={isOpen} className={className}>
      <ModalHeader icon="clock-fill" title={title}>
        <div className="flex flex-col gap-4 w-full">
          { message && (
            <p className="text-sm text-muted"><Morph>{message}</Morph></p>
          ) }

          <div className="flex items-center gap-2 mb-4 w-full">
            <div className="animate-spin">
              <Icon glyph="clock" size={20} />
            </div>

            { progress !== undefined && (
              <span className="text-xs text-muted">{Math.round(progress)}%</span>
            ) }

            <div className="w-full bg-surface rounded-full h-2 overflow-hidden">
              { progress !== undefined ? (
                <div
                  className="bg-accent h-2 rounded-full transition-all duration-300"
                  style={{ width: `${Math.max(0, Math.min(100, progress))}%` }}
                />
              ) : (
                <div
                  className="bg-accent h-2 rounded-full animate-pulse"
                  style={{
                    width: "30%",
                    animation: "indeterminate 2s ease-in-out infinite"
                  }}
                />
              )}
            </div>
          </div>

          <style jsx>{`
            @keyframes indeterminate {
              0% { transform: translateX(-100%); }
              50% { transform: translateX(300%); }
              100% { transform: translateX(-100%); }
            }
          `}</style>
        </div>
      </ModalHeader>
    </Modal>
  );
}
