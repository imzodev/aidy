import { Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { BrowserDialogProps } from '@aidyagent/shared-types';
import { Modal } from '../ui/Modal';
import { BrowserLiveView } from './BrowserLiveView';

/** An agent's browser on top of what the person was looking at. */
export function BrowserDialog(props: BrowserDialogProps) {
  return (
    <Show when={props.browserId}>
      {(browserId) => (
        // Inside an animated parent, it would only fill that parent.
        <Portal>
          <Modal
            isOpen
            size="full"
            title={props.title}
            onClose={() => props.onClose()}
          >
            <BrowserLiveView browserId={browserId()} onDone={props.onDone} />
          </Modal>
        </Portal>
      )}
    </Show>
  );
}
