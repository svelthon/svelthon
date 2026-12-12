<script lang="py">
    # A select a spread may make multiple, whose attachment chooses an option
    # and tells it by a `change`, at once or a microtask later.
    importjs { attached, deferred } from "./select_attachment.js"
    picked = "Atlas"
    later = "Atlas"
</script>

<select data-k="early" {**attached} bind:value={picked}>
    <option value="Atlas">Atlas</option>
    <option value="Beta">Beta</option>
</select>
<select data-k="later" {**deferred} bind:value={later}>
    <option value="Atlas">Atlas</option>
    <option value="Beta">Beta</option>
</select>
<p data-m="early">{picked}</p>
<p data-m="later">{later}</p>
