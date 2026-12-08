import type { TimelapseVisibility } from "@hackclub/lapse-api";

import { Modal, ModalHeader, ModalContent } from "@/components/layout/Modal";
import { VisibilityPicker } from "@/components/layout/VisibilityPicker";

export function PublishModal({ isOpen, setIsOpen, onSelect }: {
  isOpen: boolean;
  setIsOpen: (x: boolean) => void;
  onSelect: (visibility: TimelapseVisibility) => void;
}) {
  return (
    <Modal isOpen={isOpen} size="REGULAR" onClose={() => setIsOpen(false)}>
      <ModalHeader
        icon="send-fill"
        title="Publish Timelapse"
        description="Choose who can see your timelapse"
        showCloseButton={true}
        onClose={() => setIsOpen(false)}
      />
      
      <ModalContent>
        <p className="text-sm text-muted mb-4">This will decrypt your timelapse - making it undeletable. You can change the visibility later, though!</p>
        <VisibilityPicker
          value={null}
          onChange={onSelect}
        />
      </ModalContent>
    </Modal>
  );
}
