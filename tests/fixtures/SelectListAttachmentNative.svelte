<script>
    // The witness for SelectListAttachment, in Svelte.
    import { attached, deferred } from './select_attachment.js';

    const exact = [1, 2];
    let early = $state.raw('Atlas');
    let later = $state.raw('Atlas');
    let reversed = $state.raw('Atlas');

    function label(value) {
        if (value === exact) return 'same';
        if (Array.isArray(value) && String(value) === String(exact)) return 'copy';
        return String(value);
    }
</script>

<select data-k="early" {...attached} bind:value={early}>
    <option value="Atlas">Atlas</option>
    <option value={exact}>Beta</option>
</select>
<select data-k="later" {...deferred} bind:value={later}>
    <option value="Atlas">Atlas</option>
    <option value={exact}>Beta</option>
</select>
<select data-k="reversed" bind:value={reversed} {...attached}>
    <option value="Atlas">Atlas</option>
    <option value={exact}>Beta</option>
</select>
<p data-m="early">{label(early)}</p>
<p data-m="later">{label(later)}</p>
<p data-m="reversed">{label(reversed)}</p>
