<svelte:options runes={true} />

<script>
    // The same set in Svelte: the witness for BigIntMember, in runes mode, as
    // every component Svelthon compiles is; with no rune to say so, Svelte
    // takes a component for one of Svelte 4's and refuses no write.
    import { SvelteSet } from 'svelte/reactivity';

    const flags = new SvelteSet([2n ** 70n]);

    function read() {
        flags.add(2n ** 70n);

        return flags.size;
    }
</script>

<output>{read()}</output>
