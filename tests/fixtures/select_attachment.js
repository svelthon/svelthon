import { createAttachmentKey } from 'svelte/attachments';

// Chooses the second option and tells it by a `change`, as an attachment of
// the page would: at once, as the attachment runs, or a microtask later.
function choose(node) {
    node.selectedIndex = 1;
    node.dispatchEvent(new Event('change', { bubbles: true }));
}

export const attached = { multiple: false, [createAttachmentKey()]: choose };

export const deferred = { multiple: false, [createAttachmentKey()]: (node) => queueMicrotask(() => choose(node)) };
