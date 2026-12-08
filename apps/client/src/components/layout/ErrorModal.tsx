import Icon from "@hackclub/icons";
import clsx from "clsx";

import { Modal } from "@/components/layout/Modal";
import { Button } from "@/components/ui/Button";
import { LogViewer } from "@/components/layout/LogViewer";

import type { IconGlyph } from "@/common";

export interface ErrorModalButton {
  label: string;
  onClick: () => void;
  kind?: "primary" | "regular";
}

export function ErrorModal({ isOpen, setIsOpen, title = "Woops!", message, icon = "important", buttons, onClose, className }: {
  isOpen: boolean;
  setIsOpen: (x: boolean) => void;
  title?: string;
  message: string;
  icon?: IconGlyph;
  buttons?: ErrorModalButton[];
  onClose?: () => void;
  className?: string;
}) {
  onClose ??= () => {
    setIsOpen(false);
  };

  const defaultButtons: ErrorModalButton[] = [
    {
      label: "Refresh",
      onClick: () => location.reload(),
      kind: "regular" as const
    },
    {
      label: "Close",
      onClick: onClose,
      kind: "regular" as const
    }
  ];

  const finalButtons = buttons || defaultButtons;

  return (
    <Modal isOpen={isOpen} size="FULL" className={clsx("p-4! sm:p-12! lg:p-24!", className)}>
      <div className="flex flex-col p-6 gap-5 overflow-visible">
        {/* Lookout's error banner: a red-tinted card that leads with what went wrong. */}
        <div className="flex flex-row items-start gap-3.5 p-4 rounded-xl border border-red/60 bg-red/10">
          <div className="flex shrink-0 items-center justify-center size-10 rounded-lg bg-red/15 text-red">
            <Icon glyph={icon} size={26} />
          </div>
          <div className="flex flex-col gap-0.5 min-w-0">
            <h1 className="font-semibold text-base">{title}</h1>
            <p className="text-sm text-muted leading-relaxed wrap-break-word">{message}</p>
          </div>
        </div>

        <LogViewer className="w-full" />

        <div className="flex flex-row gap-3 sm:justify-end">
          {
            finalButtons.map((button, index) => (
              <Button
                key={index}
                onClick={button.onClick}
                kind={button.kind || "regular"}
                size="md"
                className="flex-1 sm:flex-none sm:min-w-32"
              >
                {button.label}
              </Button>
            ))
          }
        </div>
      </div>
    </Modal>
  );
}
