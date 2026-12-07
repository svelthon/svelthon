<script>
    // The titles of the two names a Python function bound to one value.
    import { store } from './shared_rows.svelte.py';
</script>

<p>{store.left.title} | {store.right.title}</p>
