<script>
    // Options whose getter hands an action a state, then, with `mode` "fresh",
    // nothing at its next read: the action follows the state from the read
    // its effect makes, as Svelte's `deep_read_state` makes it, once.
    const { Child, renderDraft, log, mode } = $props();
    const draft = $state({ count: 1 });
    let turns = 0;
    class DraftOptions {}

    const options = Object.defineProperty(new DraftOptions(), 'draft', {
        enumerable: true,
        get() {
            log('read draft');
            turns += 1;
            return mode === 'stable' || turns === 1 ? draft : null;
        }
    });
</script>

<button onclick={() => (draft.count += 1)}>add</button>
<output>{draft.count}</output>
<Child {renderDraft} {options} />
