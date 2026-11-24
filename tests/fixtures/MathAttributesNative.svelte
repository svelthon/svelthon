<script>
    // MathAttributes in Svelte, a list's truth written as JavaScript reads it.
    let delimiter = $state('[');
    let attrs = $state({ open: '[' });
    let reasons = $state(['busy']);
    let locks = $state({ disabled: true });
    let fenceTag = 'mfenced';

    const fence = () => ({ open: delimiter });
    const empty = () => {
        delimiter = '';
        attrs = { open: '' };
        reasons = [];
        locks = { disabled: false };
    };
</script>

<math><mfenced data-k="named" open={delimiter}><mi>x</mi></mfenced></math>
<math><mfenced data-k="spread" {...attrs}><mi>x</mi></mfenced></math>
<math><mfenced data-k="called" {...fence()}><mi>x</mi></mfenced></math>
<details data-k="details" open={delimiter}></details>
<math><mtext><button data-k="mtext" disabled={reasons.length > 0}>go</button></mtext></math>
<math><mtext><button data-k="mtextSpread" {...locks}>go</button></mtext></math>
<math><mtext><svg><foreignObject><button data-k="foreign" disabled={reasons.length > 0}>go</button></foreignObject></svg></mtext></math>
<math><semantics><mi>x</mi><annotation-xml encoding="application/mathml+xml"><mfenced data-k="annotated" {...attrs}><mi>x</mi></mfenced></annotation-xml></semantics></math>
<math><semantics><mi>x</mi><annotation-xml><mfenced data-k="unencoded" {...fence()}><mi>x</mi></mfenced></annotation-xml></semantics></math>
<math><semantics><mi>x</mi><annotation-xml encoding="text/html"><button data-k="annotatedHtml" disabled={reasons.length > 0}>go</button></annotation-xml></semantics></math>
<svelte:element this={fenceTag} data-k="dynamicNamed" xmlns={"http://www.w3.org/1998/Math/MathML"} open={delimiter}></svelte:element>
<svelte:element this={fenceTag} data-k="dynamicSpread" xmlns="http://www.w3.org/1998/Math/MathML" {...attrs}></svelte:element>
<button data-k="empty" onclick={empty}>empty</button>
