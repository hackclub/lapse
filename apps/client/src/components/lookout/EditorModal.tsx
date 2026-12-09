import { TimelapseEditor } from "@lookout/react";

import { Modal, ModalHeader, ModalContent } from "@/components/layout/Modal";

/**
 * The Lookout cut/edit step, wrapped in a Lapse-styled modal. Used right after a
 * recording stops, and again by the publish page to resume an interrupted edit while
 * the session's edit hold is still live.
 *
 * `onDone` fires when the user is finished with the editor — cuts applied or the
 * editor dismissed. Either way the session publishes (the edit hold is a lease, and
 * leaving the editor is the decision to publish), so callers should continue to the
 * publish flow.
 */
export function EditorModal({ token, apiBaseUrl, onDone }: {
  token: string;
  apiBaseUrl: string;
  onDone: () => void;
}) {
  return (
    <Modal isOpen size="FULL">
      <ModalHeader
        icon="edit"
        title="Edit your timelapse"
        description="Trim out any parts you don't want to keep."
        showCloseButton
        onClose={onDone}
      />
      <ModalContent className="px-4! pb-4! pt-2! sm:px-6! sm:pb-6! flex-1 min-h-0">
        <div className="h-[70vh] min-h-125">
          <TimelapseEditor
            token={token}
            apiBaseUrl={apiBaseUrl}
            onApplied={onDone}
            onCancel={onDone}
          />
        </div>
      </ModalContent>
    </Modal>
  );
}
