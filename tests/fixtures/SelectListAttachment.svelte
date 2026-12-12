<script lang="py">
    # The option the attachment chooses holds a list, written into the model as
    # the object itself, whichever comes first of the spread and the binding.
    importjs { attached, deferred } from "./select_attachment.js"
    exact = [1, 2]
    early = "Atlas"
    later = "Atlas"
    reversed = "Atlas"

    def label(value):
        if value is exact:
            return "same"
        if value == exact:
            return "copy"
        return str(value)
</script>

<select data-k="early" {**attached} bind:value={early}>
    <option value="Atlas">Atlas</option>
    <option value={exact}>Beta</option>
</select>
<select data-k="later" {**deferred} bind:value={later}>
    <option value="Atlas">Atlas</option>
    <option value={exact}>Beta</option>
</select>
<select data-k="reversed" bind:value={reversed} {**attached}>
    <option value="Atlas">Atlas</option>
    <option value={exact}>Beta</option>
</select>
<p data-m="early">{label(early)}</p>
<p data-m="later">{label(later)}</p>
<p data-m="reversed">{label(reversed)}</p>
