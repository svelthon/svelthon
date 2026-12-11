// Ticks a control and tells it, as a script of the page would.
export function announce(node) {
    node.dataset.announced = String(Number(node.dataset.announced || 0) + 1);
    node.checked = true;
    node.dispatchEvent(new Event('change', { bubbles: true }));
}
