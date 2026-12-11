<script lang="py">
# Groups beside a `change` handler, delegated (`onchange`) or in the capture
# phase (`onchangecapture`), one of them stopping the event, with a spread and
# without one, and one beside `bind:checked`.
before = []
after = []
stopped = []
plain_before = []
plain_after = []
checked_group = []
ticked = False
seen_before = "-"
seen_after = "-"
seen_plain_before = "-"
seen_plain_after = "-"
seen_ticked = "-"
late = []
seen_late = "-"
enabled = False
attrs = {"title": "Atlas"}
late_handlers => {"onchangecapture": stop_late} if enabled else {}


def enable():
    global enabled
    enabled = True


def stop_late(event):
    global seen_late
    seen_late = str(len(late))
    event.stopImmediatePropagation()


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


def record_ticked(event):
    global seen_ticked
    seen_ticked = "yes" if ticked else "no"


def stop(event):
    event.stopImmediatePropagation()
</script>

<input data-k="before" type="checkbox" value="Atlas" {**attrs} onchange={record_before} bind:group={before} />
<input data-k="after" type="checkbox" value="Atlas" {**attrs} bind:group={after} onchangecapture={record_after} />
<input data-k="stopped" type="checkbox" value="Atlas" {**attrs} onchangecapture={stop} bind:group={stopped} />
<input data-k="plain_before" type="checkbox" value="Atlas" onchange={record_plain_before} bind:group={plain_before} />
<input data-k="plain_after" type="checkbox" value="Atlas" bind:group={plain_after} onchangecapture={record_plain_after} />
<input data-k="ticked" type="checkbox" value="Atlas" bind:checked={ticked} onchange={record_ticked} bind:group={checked_group} />
<button data-enable onclick={enable}>enable</button>
<input data-k="late" type="checkbox" value="Atlas" {**late_handlers} bind:group={late} />
<output data-m="before">{",".join(before)}|{seen_before}</output>
<output data-m="after">{",".join(after)}|{seen_after}</output>
<output data-m="stopped">{",".join(stopped)}</output>
<output data-m="plain_before">{",".join(plain_before)}|{seen_plain_before}</output>
<output data-m="plain_after">{",".join(plain_after)}|{seen_plain_after}</output>
<output data-m="ticked">{",".join(checked_group)}|{seen_ticked}</output>
<output data-m="late">{",".join(late)}|{seen_late}</output>
