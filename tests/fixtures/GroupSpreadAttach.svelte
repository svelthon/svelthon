<script lang="py">
# Groups beside a spread bringing an attachment that ticks the control as it
# installs, from JavaScript's object or from a dict, before the binding or
# after it, one whose attachment fills the model instead, ones changing the
# list in place, ones that also send `change`, and one beside an action.
importjs { untrack } from "svelte"
importjs { prime, announce, createAttachmentKey } from "./prime-field.js"

given: object
spread_early = []
spread_late = []
dict_early = []
dict_late = []
seeded = []
appended = []
cleared = ["Atlas"]
announced = []
announced_late = []
acted = []
heard_group = []
heard = "-"


def hear(event):
    global heard
    heard = "heard"


def seed(node):
    global seeded
    seeded = ["Atlas"]


def append(node):
    untrack(lambda: appended.append("Atlas"))


def clear(node):
    untrack(lambda: cleared.clear())


def noop(node):
    pass


local = {createAttachmentKey(): prime}
seeding = {createAttachmentKey(): seed}
appending = {createAttachmentKey(): append}
clearing = {createAttachmentKey(): clear}
announcing = {createAttachmentKey(): announce}
</script>

<input data-k="spread_early" type="checkbox" value="Atlas" {**given} bind:group={spread_early} />
<input data-k="spread_late" type="checkbox" value="Atlas" bind:group={spread_late} {**given} />
<input data-k="dict_early" type="checkbox" value="Atlas" {**local} bind:group={dict_early} />
<input data-k="dict_late" type="checkbox" value="Atlas" bind:group={dict_late} {**local} />
<input data-k="seeded" type="checkbox" value="Atlas" {**seeding} bind:group={seeded} />
<input data-k="appended" type="checkbox" value="Atlas" {**appending} bind:group={appended} />
<input data-k="cleared" type="checkbox" value="Atlas" {**clearing} bind:group={cleared} />
<input data-k="announced" type="checkbox" value="Atlas" {**announcing} bind:group={announced} />
<input data-k="announced_late" type="checkbox" value="Atlas" bind:group={announced_late} {**announcing} />
<input data-k="acted" type="checkbox" value="Atlas" {**local} use:noop bind:group={acted} />
<!-- svelte-ignore event_directive_deprecated -->
<input data-k="heard" type="checkbox" value="Atlas" {**announcing} on:change={hear} bind:group={heard_group} />
<output data-m="spread_early">{",".join(spread_early)}</output>
<output data-m="spread_late">{",".join(spread_late)}</output>
<output data-m="dict_early">{",".join(dict_early)}</output>
<output data-m="dict_late">{",".join(dict_late)}</output>
<output data-m="seeded">{",".join(seeded)}</output>
<output data-m="appended">{",".join(appended)}</output>
<output data-m="cleared">{",".join(cleared)}</output>
<output data-m="announced">{",".join(announced)}</output>
<output data-m="announced_late">{",".join(announced_late)}</output>
<output data-m="acted">{",".join(acted)}</output>
<output data-m="heard">{heard}|{",".join(heard_group)}</output>
