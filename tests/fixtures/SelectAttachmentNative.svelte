<script>
    // The witness for SelectAttachment, in Svelte.
    import { attached, deferred } from './select_attachment.js';

    let picked = $state('Atlas');
    let later = $state('Atlas');
</script>

<select data-k="early" {...attached} bind:value={picked}>
    <option value="Atlas">Atlas</option>
    <option value="Beta">Beta</option>
</select>
<select data-k="later" {...deferred} bind:value={later}>
    <option value="Atlas">Atlas</option>
    <option value="Beta">Beta</option>
</select>
<p data-m="early">{picked}</p>
<p data-m="later">{later}</p>
