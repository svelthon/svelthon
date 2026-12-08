// An action that ticks its control at the install, as a field shows an option
// from a saved draft.
export function prime(node) {
    node.checked = true;
}

// And one that writes its value, the label a form sends for it.
export function relabel(node) {
    node.value = 'Guide';
}
