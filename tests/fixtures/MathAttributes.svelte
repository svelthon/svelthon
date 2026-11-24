<script lang="python">
# MathML's attributes are text: a fence's `open` is its delimiter, by name, by
# spread or by a call's spread, where HTML's `open` is a truth. And an HTML
# element in a formula, under a text integration point or an SVG
# `foreignObject`, is HTML's: its `disabled` is a truth.
delimiter = "["
attrs = {"open": "["}
reasons = ["busy"]
locks = {"disabled": ["busy"]}
fence_tag = "mfenced"


def fence():
    return {"open": delimiter}


def empty():
    global delimiter, attrs, reasons, locks
    delimiter = ""
    attrs = {"open": ""}
    reasons = []
    locks = {"disabled": []}
</script>

<math><mfenced data-k="named" open={delimiter}><mi>x</mi></mfenced></math>
<math><mfenced data-k="spread" {**attrs}><mi>x</mi></mfenced></math>
<math><mfenced data-k="called" {**fence()}><mi>x</mi></mfenced></math>
<details data-k="details" open={delimiter}></details>
<math><mtext><button data-k="mtext" disabled={reasons}>go</button></mtext></math>
<math><mtext><button data-k="mtextSpread" {**locks}>go</button></mtext></math>
<math><mtext><svg><foreignObject><button data-k="foreign" disabled={reasons}>go</button></foreignObject></svg></mtext></math>
<math><semantics><mi>x</mi><annotation-xml encoding="application/mathml+xml"><mfenced data-k="annotated" {**attrs}><mi>x</mi></mfenced></annotation-xml></semantics></math>
<math><semantics><mi>x</mi><annotation-xml><mfenced data-k="unencoded" {**fence()}><mi>x</mi></mfenced></annotation-xml></semantics></math>
<math><semantics><mi>x</mi><annotation-xml encoding="text/html"><button data-k="annotatedHtml" disabled={reasons}>go</button></annotation-xml></semantics></math>
<svelte:element this={fence_tag} data-k="dynamicNamed" xmlns={"http://www.w3.org/1998/Math/MathML"} open={delimiter}></svelte:element>
<svelte:element this={fence_tag} data-k="dynamicSpread" xmlns="http://www.w3.org/1998/Math/MathML" {**attrs}></svelte:element>
<button data-k="empty" onclick={empty}>empty</button>
