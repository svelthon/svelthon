<script>
    // The title of a row and of the book chosen, one object held by two names.
    import { store } from './shared_rows.svelte.py';
</script>

<p>{store.rows[0].title} | {store.left.title}</p>
