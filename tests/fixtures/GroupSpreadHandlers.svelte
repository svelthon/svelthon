<script lang="py">
# Groups beside an `on:change` handler written before the binding or after
# it, one of them stopping the event, with a spread and without one.
before = []
after = []
stopped = []
plain_before = []
plain_after = []
seen_before = "-"
seen_after = "-"
seen_plain_before = "-"
seen_plain_after = "-"
attrs = {"title": "Atlas"}


def record_before(event):
    global seen_before
    seen_before = str(len(before))


def record_after(event):
    global seen_after
    seen_after = str(len(after))


def record_plain_before(event):
    global seen_plain_before
    seen_plain_before = str(len(plain_before))


def record_plain_after(event):
    global seen_plain_after
    seen_plain_after = str(len(plain_after))


def stop(event):
    event.stopImmediatePropagation()
</script>

<!-- svelte-ignore event_directive_deprecated -->
<input data-k="before" type="checkbox" value="Atlas" {**attrs} on:change={record_before} bind:group={before} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="after" type="checkbox" value="Atlas" {**attrs} bind:group={after} on:change={record_after} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="stopped" type="checkbox" value="Atlas" {**attrs} on:change={stop} bind:group={stopped} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="plain_before" type="checkbox" value="Atlas" on:change|stopPropagation={record_plain_before} bind:group={plain_before} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="plain_after" type="checkbox" value="Atlas" bind:group={plain_after} on:change={record_plain_after} />
<output data-m="before">{",".join(before)}|{seen_before}</output>
<output data-m="after">{",".join(after)}|{seen_after}</output>
<output data-m="stopped">{",".join(stopped)}</output>
<output data-m="plain_before">{",".join(plain_before)}|{seen_plain_before}</output>
<output data-m="plain_after">{",".join(plain_after)}|{seen_plain_after}</output>
