// An action that ticks its control at the install, as a field shows an option
// from a saved draft.
export function prime(node) {
    node.checked = true;
}

// And one that tells the page, as a widget reports the option it restored.
export function announce(node) {
    prime(node);
    node.dispatchEvent(new Event('change', { bubbles: true }));
}

// And one that writes its value, the label a form sends for it.
export function relabel(node) {
    node.value = 'Guide';
}

export { createAttachmentKey } from 'svelte/attachments';
