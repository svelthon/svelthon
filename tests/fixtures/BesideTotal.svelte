<script>
    import { store } from './shared_rows.svelte.py';

    let { nested = false } = $props();
</script>

<p>{(nested ? store.rows[0] : store.rows)?.pageInfo?.total ?? 'none'}</p>
