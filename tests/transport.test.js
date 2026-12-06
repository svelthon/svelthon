// What Python hands the browser through SvelteKit's transport, written and read
// as SvelteKit writes and reads it, devalue's JSON for a navigation and its
// JavaScript for the page it renders: the same types at the other end, the
// sharing and the cycles, an instance of the class it was (`transport.js`).
import { test, expect, vi } from 'vitest';
import * as devalue from 'devalue';
import { transport, codecLoaded, serverLoad, liveLoad, applicationTransport, rebuilt } from '../src/lib/transport.js';
import { pickled, unpickled } from 'bryntime';
import { __brycomp_pybridge, pyBind, routeLoad, routeServerLoad, routeActions, routeData, remoteHelper } from '../src/lib/bridge.js';
import {
    values,
    shared_complex,
    load,
    layout,
    merge_layout,
    merge_section,
    merge_page,
    wide_page,
    walked,
    pointed,
    streamed,
    streamed_point,
    actions,
    one,
    two,
    callables,
    callables_load,
    lossy,
    unpicklable,
    remote_lossy,
    remote_batch,
    remote_live,
    remote_hook,
    bumped,
    kept,
    stored,
    STORE,
    hooked,
    Point,
    describe,
    data_of
} from './fixtures/transport_data.py';
import { Vault } from './fixtures/transport_vault.py';
import { mount, flushSync } from './mounted.js';
import FormAnswer from './fixtures/FormAnswer.svelte';

const $B = globalThis.__BRYTHON__;
const { encode, decode } = transport.svelthon;
const CODEC = Symbol.for('svelthon.codec');

// As a navigation carries it, and as the page SvelteKit renders writes it.
const viaJson = (value) => devalue.parse(devalue.stringify(value, { svelthon: encode }), { svelthon: decode });
const viaScript = (value) => {
    const replacer = (thing) => {
        const made = encode(thing);

        return made ? `app.decode('svelthon', ${devalue.uneval(made, replacer)})` : undefined;
    };

    return new Function('app', `return ${devalue.uneval(value, replacer)}`)({ decode: (_, made) => decode(made) });
};

const shown = (value) => String(describe(pyBind(value)));

test.for([
    ['tuple', 'tuple:(1, (2, 3))'],
    ['keys', "dict:{1: 'a', None: 'b'}"],
    ['set', "set:{'c', 'a', 'b'}"],
    ['shared', 'dict:{\'a\': [1], \'b\': [1]} same=True'],
    ['loop', 'list:[1, [...]] cycle=True'],
    ['point', 'Point:Point(3)'],
    ['bytes', "bytes:b'ab'"],
    ['complex', 'complex:(1-2j)'],
    ['money', 'Money:(3+4j)']
])('%s reads in Python as it was written, by either way', ([key, expected]) => {
    const value = $B.$getitem(pyBind(values()), key);

    expect(shown(viaJson({ value: viewOrSelf(value) }).value)).toBe(expected);
    expect(shown(viaScript({ value: viewOrSelf(value) }).value)).toBe(expected);
});

test('an iterator part-way crosses where it stands, in the dict that holds it', () => {
    const crossed = viaJson({ data: __brycomp_pybridge.bound(pyBind(values())) }).data;

    expect(String(describe($B.$getitem(pyBind(crossed), 'zipped')))).toBe("zip:[(2, 'b'), (3, 'c')]");
});

// What a `load()` or a prop hands JavaScript: the view, or the scalar itself.
function viewOrSelf(value) {
    return __brycomp_pybridge.bound(value);
}

test('the data of a load() keeps its floats at the top, and its page reads a dict', async () => {
    const node = await routeLoad(load, 'load — transport')({});
    const crossed = viaScript({ type: 'data', data: node }).data;

    // SvelteKit's merge of a layout's data into its page's.
    const parent = await routeLoad(layout, 'layout — transport')({});
    const merged = { ...viaJson(parent), ...crossed };

    expect(merged.top).toBe(1);
    expect(merged.both).toBe('page');
    expect(String(describe(routeData(merged)))).toBe("dict:{'both': 'page', 'first': 2.0, 'top': 1.0, 'rows': (1, 2)}");
});

// The merge is `{**layout, **page}`: a page's value that reads in JavaScript as
// the layout's did is the page's, `1` over `1.0`, the layout's keys first; two
// keys JavaScript names alike, `1` and `"1"`, are two; `1.0` and `1` are one,
// the layout's key with the page's value. Each node's data unmarked when it
// held nothing JavaScript reads back otherwise, the layout's value stood; and
// a key that shared its name with another took its place. As the server renders
// it, in the browser each node's data crossed, and run there by a universal
// `load()`.
test.for([
    ['typed', "dict:{'amount': 1, 'layer': 'page', 'masthead': 'm', 'page_field': 'p'}"],
    ['int-str', "dict:{1: 'layout-int', 'shared': 'page', 'layout_field': 'layout only', '1': 'page-string', 'page_field': 'page only'}"],
    ['str-int', "dict:{'1': 'layout-string', 'shared': 'page', 'layout_field': 'layout only', 1: 'page-int', 'page_field': 'page only'}"],
    ['float-int', "dict:{1.0: 'page'}"]
])('a layout and its page merge as {**layout, **page}: %s', async ([kind, expected]) => {
    const event = { kind };
    const [served, page] = [await routeServerLoad(merge_layout, 'layout — merge')(event), await routeServerLoad(merge_page, 'page — merge')(event)];
    const crossed = { ...viaJson(served), ...viaScript({ type: 'data', data: page }).data };
    const universal = { ...(await routeLoad(merge_layout, 'layout — merge')(event)), ...(await routeLoad(merge_page, 'page — merge')(event)) };

    expect([{ ...served, ...page }, crossed, universal].map((data) => String(describe(routeData(data))))).toEqual([expected, expected, expected]);
});

// And three nodes writing keys equal in Python that JavaScript tells apart,
// `True`, `1`, `True`: the first node's key with the page's value, where the
// nested layout's stood, the third write having gone to the first key's place
// before the dict was made of them.
test.for([
    ['bool-int-bool', "dict:{True: 'page'}"],
    ['int-bool-int', "dict:{1: 'page'}"]
])('three nodes merge as {**root, **section, **page}: %s', async ([kind, expected]) => {
    const event = { kind };
    const [root, section, page] = [
        await routeServerLoad(merge_layout, 'root — merge')(event),
        await routeServerLoad(merge_section, 'section — merge')(event),
        await routeServerLoad(merge_page, 'page — merge')(event)
    ];
    const crossed = { ...viaJson(root), ...viaJson(section), ...viaScript({ type: 'data', data: page }).data };

    expect([{ ...root, ...section, ...page }, crossed].map((data) => String(describe(routeData(data))))).toEqual([expected, expected]);
});

// And a node of JavaScript's after a Python one, writing the name of a Python
// key, `"1"` over the layout's `1`: its key is the string, and the Python one
// stays, where it was taken out.
test('a JavaScript node writing the name of a Python key adds its own', async () => {
    const served = await routeServerLoad(merge_layout, 'layout — merge')({ kind: 'int-str' });

    expect(String(describe(routeData({ ...served, 1: 'from-js' })))).toBe("dict:{1: 'layout-int', 'shared': 'layout', 'layout_field': 'layout only', '1': 'from-js'}");
});

// And a layout in JavaScript before its Python page: its names first, as
// `{**layout, **page}` has them, its key of integer form among them, and the
// page's `1` where the page wrote it, after the names before it. They came
// after the page's. As the server renders it, crossed, and run in the browser.
test('a layout in JavaScript before its Python page gives its names first', async () => {
    const event = { kind: 'str-int' };
    const layout = { 2: 'js-int', masthead: 'js', shared: 'layout' };
    const [served, universal] = [await routeServerLoad(merge_page, 'page — merge')(event), await routeLoad(merge_page, 'page — merge')(event)];
    const merged = [{ ...layout, ...served }, { ...layout, ...viaScript({ type: 'data', data: served }).data }, { ...layout, ...universal }];
    const expected = "dict:{'2': 'js-int', 'masthead': 'js', 'shared': 'page', 1: 'page-int', 'page_field': 'page only'}";

    expect(merged.map((data) => String(describe(routeData(data))))).toEqual([expected, expected, expected]);
});

// And a node whose keys are all of integer form, which no name of its own
// places: a page after its layout's names, a layout in JavaScript's among
// them, as `{**layout, **page}` has them, where they came before them; a
// layout before the names of a page of Python's that comes after it.
test('keys of integer form alone come after the names of the nodes before them', async () => {
    const [layout, page] = [await routeServerLoad(merge_layout, 'layout — merge')({ kind: 'years' }), await routeServerLoad(merge_page, 'page — merge')({ kind: 'years' })];
    const named = await routeServerLoad(merge_page, 'page — merge')({ kind: 'typed' });
    const read = (data) => String(describe(routeData(data)));

    expect([read({ heading: 'h', summary: 's', ...page }), read({ heading: 'h', summary: 's', ...viaScript({ type: 'data', data: page }).data })]).toEqual([
        "dict:{'heading': 'h', 'summary': 's', 2025: 'Grace', 2024: 'Edsger'}",
        "dict:{'heading': 'h', 'summary': 's', 2025: 'Grace', 2024: 'Edsger'}"
    ]);
    expect(read({ ...layout, ...named })).toBe("dict:{2023: 'Ada', 'amount': 1, 'layer': 'page', 'page_field': 'p'}");
});

// And a page of twenty thousand keys of integer form between two names, read
// in one pass: each key searching its node's next name again took seconds.
test('a route of thousands of keys of integer form is read in one pass', async () => {
    const data = { masthead: 'js', ...(await routeServerLoad(wide_page, 'page — wide')({ size: 20000 })) };
    const started = performance.now();
    const keys = [...$B.make_js_iterator(routeData(data))];

    expect([performance.now() - started < 1000, keys.length, keys.slice(0, 3), keys.at(-1)]).toEqual([true, 20003, ['masthead', 'head', 0], 'tail']);
});

// And a `load()` of JavaScript's that leaves a Python key out of what it
// returns: its copy carries the symbol that says where the values came from,
// and the key left out came back, `"omitted" in data` true where Svelte's page
// saw it gone. As the server holds the node's data and as the browser reads it.
test.for([
    ['by destructuring', ({ layout_field, ...rest }) => rest, "dict:{1: 'layout-int', 'shared': 'layout'}"],
    ['by deleting it from a copy', (data) => {
        const copy = { ...data };

        delete copy.shared;
        return copy;
    }, "dict:{1: 'layout-int', 'layout_field': 'layout only'}"],
    ['under another name', ({ layout_field, ...rest }) => ({ ...rest, renamed: layout_field }), "dict:{1: 'layout-int', 'shared': 'layout', 'renamed': 'layout only'}"]
])('a key a JavaScript load() leaves out is gone, %s', async ([, project, expected]) => {
    const served = await routeServerLoad(merge_layout, 'layout — merge')({ kind: 'int-str' });

    expect([project(served), project(viaJson(served))].map((data) => String(describe(routeData(data))))).toEqual([expected, expected]);
});

// And left out by a page whose layout gives a key of the same name: the merge
// holds the layout's, and the page's came back over it, `data[1] == "page"`
// where Python's merge of what each returned has `data["1"]` alone, and the
// layout's `2.0` was read as the page's `1`.
test.for([
    ['str-int', ({ 1: left, ...rest }) => rest, "dict:{'1': 'layout-string', 'shared': 'page', 'layout_field': 'layout only', 'page_field': 'page only'}"],
    ['float-other', ({ score, ...rest }) => rest, "dict:{'score': 2.0}"]
])('a key a page leaves out under its layout’s name is the layout’s: %s', async ([kind, project, expected]) => {
    const event = { kind };
    const [served, page] = [await routeServerLoad(merge_layout, 'layout — merge')(event), await routeServerLoad(merge_page, 'page — merge')(event)];
    const merged = [{ ...served, ...project(page) }, { ...viaJson(served), ...project(viaScript({ type: 'data', data: page }).data) }];

    expect(merged.map((data) => String(describe(routeData(data))))).toEqual([expected, expected]);
});

// A `load()` of JavaScript's returning Python values that share a list, at any
// depth, in an array or a Map: written whole from the outermost container that
// holds two, SvelteKit's envelope aside, they share it in the browser too, and
// each container stays JavaScript's own, a BigInt beside them and a cycle
// through them as well.
test.for([
    ['JSON', viaJson],
    ['the page’s script', viaScript]
])('the Python values a JavaScript load() returns keep what they share, and its containers theirs, by %s', ([, via]) => {
    const returned = { one, nested: { two }, both: [one], held: new Map([['two', two]]), big: 2n ** 70n };

    returned.self = returned;

    const data = via({ type: 'data', data: returned, uses: {} }).data;

    expect(data.nested.two.list).toBe(data.one.list);
    expect(data.both[0]).toBe(data.one);
    expect(data.held.get('two')).toBe(data.nested.two);
    expect([Array.isArray(data.both), data.held instanceof Map, typeof data.big, data.self === data]).toEqual([true, true, 'bigint', true]);
    data.one.list.push(9);
    expect([...data.nested.two.list]).toEqual([1, 9]);
});

// A `load()`'s own result may name its fields `type` and `uses`, as data does:
// it is no envelope of SvelteKit's, which holds `data` and its `uses` an
// object, and what its Python values share is kept as any result's is.
test.for([
    ['JSON', viaJson],
    ['the page’s script', viaScript]
])('a load() result with type and uses fields of its own keeps what its Python values share, by %s', ([, via]) => {
    const returned = { type: 'data', uses: 2, first: one, second: { two } };
    const data = via({ type: 'data', data: returned, uses: {} }).data;

    expect([data.second.two.list === data.first.list, data.type, data.uses]).toEqual([true, 'data', 2]);
});

// Nor one with the very shape of that envelope, `uses` an object: what its
// Python values share was lost on a navigation, where SvelteKit writes the
// data of the request alone, and kept by the page's script, around the data
// that crosses as its own whole (`crossedData`).
test.for([
    ['a request for the data', { isDataRequest: true }, (data) => viaJson(data)],
    ['the page’s script', {}, (data) => viaScript({ type: 'data', data, uses: {} }).data]
])('a load() result with the very shape of SvelteKit’s envelope keeps what its Python values share, by %s', async ([, event, via]) => {
    const data = via(await serverLoad(() => ({ type: 'data', data: { rows: one }, uses: { options: two } }))(event));

    expect([data.uses.options.list === data.data.rows.list, data.type]).toEqual([true, 'data']);
});

// An array read as devalue reads it, its own indices by index: walked by its
// iterator, one of its own that skipped an index hid the Python value there,
// and the two crossed apart on a navigation; an index its prototype answered,
// a hole of the array, was read and crossed as an item of its own. Neither
// the iterator nor the prototype is asked, as devalue asks neither; and past
// a hole, as devalue weighs it, each slot of an array mostly full, an index
// that is its own and not enumerable among them, and only the indices its keys
// name of one mostly empty: an array of two hundred thousand slots holding
// one string was asked for each, and the item at an index not enumerable
// after a hole was lost.
test.for([
    ['a request for the data', { isDataRequest: true }, (data) => viaJson(data)],
    ['the page’s script', {}, (data) => viaScript({ type: 'data', data, uses: {} }).data]
])('an array’s Python values keep what they share, read by index as devalue reads it, by %s', async ([, event, via]) => {
    const asked = [];
    const sampled = [one, two];
    const answered = Object.setPrototypeOf(
        [one, , two],
        Object.create(Array.prototype, { 1: { get: () => (asked.push('prototype'), 'placeholder') } })
    );
    const far = [];
    const hidden = [one, , , two];

    sampled[Symbol.iterator] = function* () {
        asked.push('iterator');
        yield this[0];
    };
    far[200_000] = 'far';
    Object.defineProperty(hidden, 2, { value: 'selected', enumerable: false, writable: true, configurable: true });

    const owned = vi.spyOn(Object, 'hasOwn');
    const data = via(await serverLoad(() => ({ sampled, answered, far, hidden }))(event));
    const slots = owned.mock.calls.length;

    owned.mockRestore();

    expect([
        data.sampled[1].list === data.sampled[0].list,
        data.answered[2].list === data.answered[0].list,
        Object.hasOwn(data.answered, 1),
        data.answered.length,
        asked,
        [data.far.length, data.far[200_000], slots < 1000],
        [data.hidden[2], Object.hasOwn(data.hidden, 1), data.hidden[3].list === data.hidden[0].list]
    ]).toEqual([true, true, false, 3, [], [200_001, 'far', true], ['selected', false, true]]);
});

// An object with a key that is a `Symbol`, which devalue refuses, `Cannot
// stringify POJOs with symbolic keys`, is refused where its Python values cross
// together too: the group made of it dropped the key and the page showed
// without it. Refused as the data of a request and as the `load()` returns for
// the page; one devalue takes, its symbol not enumerable, crosses.
test('a JavaScript object with a symbol key around Python values is refused as devalue refuses it', async () => {
    const caption = Symbol('caption');
    const returned = () => ({ payload: { [caption]: 'shown', one, two } });
    const hidden = { payload: Object.defineProperty({ one, two }, caption, { value: 'hidden', enumerable: false }) };
    const refused = /Cannot stringify POJOs with symbolic keys/;

    expect(() => viaJson(returned())).toThrow(refused);
    await expect(serverLoad(returned)({})).rejects.toThrow(refused);

    const data = viaJson(hidden);

    expect(data.payload.two.list).toBe(data.payload.one.list);
});

// A group decoded before its values can be rebuilt, SvelteKit's remote data at
// hydration among them: copies JavaScript reads, each read by Python, once the
// codec is there, as the value rebuilt. So does a page, through the array of
// JavaScript's that holds them, and a copy alone two levels down: the engine,
// walking those, read each as the plain object.
test('a group read before the codec is there is copies, each read by Python as its value', () => {
    const view = __brycomp_pybridge.bound(pyBind(values()));
    const made = devalue.stringify({ point: view.point, two }, { svelthon: encode });
    const listed = devalue.stringify({ items: [view.point, two] }, { svelthon: encode });
    const deep = devalue.stringify({ deep: { value: view.point } }, { svelthon: encode });
    const codec = globalThis[CODEC];
    let group;
    let items;
    let nested;

    delete globalThis[CODEC];

    try {
        [group, items, nested] = [made, listed, deep].map((one) => devalue.parse(one, { svelthon: decode }));
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    expect(JSON.stringify(group.point)).toBe('{"x":3}');
    expect([shown(group.point), shown(group.two)]).toEqual(['Point:Point(3)', "dict:{'list': [1]}"]);
    expect([...$B.make_js_iterator($B.$getitem(routeData(items), 'items'))].map(shown)).toEqual(['Point:Point(3)', "dict:{'list': [1]}"]);
    expect(shown($B.$getitem($B.$getitem(routeData(nested), 'deep'), 'value'))).toBe('Point:Point(3)');
});

// The data of a server's `load()` for a page it renders, which crosses, its page
// reads there too as the browser reads it, the value pickle carries, and the
// browser rebuilds it from the very structure the server rebuilt it from: a
// reduction that hands over another value at each pass reads the same. A
// universal `load()`'s, which never crosses, is read as it was returned, and so
// is the data of a data request, where no page renders. What pickle refuses is
// refused at the `load()`, in its words. Data no copy of could differ from is
// the value itself, a store the module keeps among them, its structure made
// at each `load()`.
test('a server’s load() hands its page the value pickle carries, a universal one what it returned', async () => {
    const seen = (data) => String($B.$getattr(pyBind(data.reduced), 'seen'));
    const server = await routeServerLoad(lossy, 'lossy — transport')({});
    const counted = (data) => String($B.$getattr(pyBind(data.bumped), 'n'));
    const once = await routeServerLoad(bumped, 'bumped — transport')({});

    expect([seen(server), seen(await routeLoad(lossy, 'lossy — transport')({}))]).toEqual(['kept', 'changed']);
    expect(seen(await routeServerLoad(lossy, 'lossy — transport')({ isDataRequest: true }))).toBe('changed');
    expect(seen(viaScript({ type: 'data', data: server, uses: {} }).data)).toBe('kept');
    expect([counted(once), counted(viaScript({ type: 'data', data: once, uses: {} }).data)]).toEqual(['2', '2']);
    await expect(routeServerLoad(unpicklable, 'unpicklable — transport')({})).rejects.toThrow(/Can't pickle/);

    const rows = $B.$getitem(pyBind(STORE), 'rows');
    const store = await routeServerLoad(stored, 'stored — transport')({});

    expect(pyBind(store.rows)).toBe(rows);
    expect(shown(viaScript({ type: 'data', data: store, uses: {} }).data.rows)).toBe('list:[Point(1), Point(2)] cycle=False');
    $B.$call($B.$getattr(rows, 'append'), $B.$call(pyBind(Point), 3));

    try {
        const again = await routeServerLoad(stored, 'stored — transport')({});

        expect(shown(viaScript({ type: 'data', data: again, uses: {} }).data.rows)).toBe('list:[Point(1), Point(2), Point(3)] cycle=False');
    } finally {
        $B.$call($B.$getattr(rows, 'pop'));
    }
});

// What pickle refuses as SvelteKit writes the data, the transport throws with a
// place in the data, as devalue's own errors have one: SvelteKit reads it.
test('a refusal the transport throws has its place in the data, which SvelteKit reads', () => {
    const view = __brycomp_pybridge.bound(pyBind(remote_hook()));
    let caught;

    try {
        devalue.stringify({ data: view }, { svelthon: encode });
    } catch (error) {
        caught = error;
    }

    expect([caught?.path, String(caught?.message)]).toEqual(['', expect.stringMatching(/Can't pickle/)]);
});

// A `load()` of a JavaScript server module returning Python values: its page
// reads on the server what the browser reads, one value or a group of them,
// what they share still shared; the data of a data request as it was.
test('a JavaScript server load() hands its page the Python values it returns as the browser reads them', async () => {
    const seen = (one) => String($B.$getattr(pyBind(one), 'seen'));
    const returned = () => ({ reduced: remote_lossy().reduced, label: 'js' });
    const grouped = async () => ({ one, two, reduced: remote_lossy().reduced });
    const single = await serverLoad(returned)({});
    const group = await serverLoad(grouped)({});

    expect([seen(single.reduced), single.label, seen((await serverLoad(returned)({ isDataRequest: true })).reduced)]).toEqual(['kept', 'js', 'changed']);
    expect([seen(group.reduced), group.one.list === group.two.list]).toEqual(['kept', true]);
    expect(seen(viaScript({ type: 'data', data: group, uses: {} }).data.reduced)).toBe('kept');
    expect(seen(viaJson({ data: single }).data.reduced)).toBe('kept');

    // Handed by a getter, at the top or deeper: the walk preparing the page
    // calls none, as the walk ahead of devalue, and the page on the server
    // reads the value the server holds, where the browser reads its copy.
    const behind = await serverLoad(() => ({
        get reduced() {
            return remote_lossy().reduced;
        },
        nested: {
            get reduced() {
                return remote_lossy().reduced;
            }
        }
    }))({});

    expect([seen(behind.reduced), seen(behind.nested.reduced)]).toEqual(['changed', 'changed']);

    // A Map whose iterator hands pairs that are no arrays, each read as
    // devalue reads it, `[key, value]`: flattened, the pair was taken whole,
    // and the value in it was not rebuilt.
    const paired = new Map([['report', remote_lossy().reduced]]);
    const pairs = paired[Symbol.iterator].bind(paired);

    paired[Symbol.iterator] = function* () {
        for (const [key, value] of pairs()) yield Object.assign(Object.create({ *[Symbol.iterator]() { yield this[0]; yield this[1]; } }), { 0: key, 1: value });
    };

    expect(seen((await serverLoad(() => ({ paired }))({})).paired.get('report'))).toBe('kept');

    // No code of the author's run before the page, which runs a getter itself
    // as SvelteKit's merge does: run by the walk too, a getter ran twice,
    // `ticket 2` where SvelteKit shows `ticket 1`. Among Python values, the
    // group writes the data once, as devalue does, an iterator walked by it
    // alone, and the page reads what it wrote.
    let reads = 0;
    let walks = 0;
    const counted = (extra) =>
        serverLoad(() => ({
            ...extra,
            get ticket() {
                reads += 1;
                return reads;
            }
        }))({});
    const plain = await counted({});
    const plainSeen = [reads, plain.ticket];

    reads = 0;

    const mixed = await counted({ reduced: remote_lossy().reduced });
    const mixedSeen = [mixed.ticket, mixed.ticket, reads];
    const walked = new Map([['report', remote_lossy().reduced]]);
    const entries = walked[Symbol.iterator].bind(walked);

    walked[Symbol.iterator] = function* () {
        walks += 1;
        yield* entries();
    };
    await serverLoad(() => ({ walked }))({});

    expect([...plainSeen, ...mixedSeen, walks]).toEqual([0, 1, 1, 1, 1, 1]);

    // A key `__proto__` the data holds as its own, as `JSON.parse` writes one,
    // copied as a key: assigned, it set the copy's prototype, the page read
    // `role` off it and devalue no longer saw the key it refuses.
    const parsed = await serverLoad(() => JSON.parse('{"__proto__": {"role": "admin"}, "ok": 1}'))({});

    expect([Object.hasOwn(parsed, '__proto__'), Object.getPrototypeOf(parsed) === Object.prototype, parsed.role]).toEqual([true, true, undefined]);

    // And deeper, as SvelteKit spreads the data alone and lets the page read
    // what lies under it: a getter of a nested object, of one holding itself
    // or at an index, and the iterator of a Set of a class of its own, run by
    // the page alone.
    let deep = 0;
    let bagWalks = 0;
    const counter = () => ({
        get ticket() {
            deep += 1;
            return deep;
        }
    });
    const nested = await serverLoad(() => ({ nested: counter() }))({});
    const nestedSeen = [deep, nested.nested.ticket];

    deep = 0;

    const looped = counter();

    looped.self = looped;

    const cycled = await serverLoad(() => looped)({});
    const cycledSeen = [deep, cycled.self.ticket];

    deep = 0;

    const indexed = Object.defineProperty([0], 0, {
        get() {
            deep += 1;
            return deep;
        },
        enumerable: true,
        configurable: true
    });
    const paged = await serverLoad(() => ({ indexed }))({});
    const indexedSeen = [deep, paged.indexed[0]];

    class CountingSet extends Set {
        *[Symbol.iterator]() {
            bagWalks += 1;
            yield* Set.prototype.values.call(this);
        }
    }

    const bagged = await serverLoad(() => ({ bag: new CountingSet([1, 2]) }))({});
    const baggedSeen = [bagWalks, [...bagged.bag], bagWalks];

    expect([...nestedSeen, ...cycledSeen, ...indexedSeen, ...baggedSeen]).toEqual([0, 1, 0, 1, 0, 1, 0, [1, 2], 1]);

    // The data made again for its `load()` holds every own property of the
    // data, as the page SvelteKit hands the data itself to reads them: one not
    // enumerable was dropped by a copy, and a getter kept as one.
    const record = Object.defineProperty(
        {
            get ticket() {
                return 1;
            }
        },
        'title',
        { value: 'Report', enumerable: false }
    );
    const pagedRecord = await serverLoad(() => record)({});

    expect([pagedRecord.ticket, Object.getOwnPropertyDescriptor(pagedRecord, 'ticket').get !== undefined, pagedRecord.title, Object.getOwnPropertyDescriptor(pagedRecord, 'title')?.enumerable]).toEqual([
        1,
        true,
        'Report',
        false
    ]);

    // A symbol key among them, which devalue then refuses as SvelteKit's
    // own data: copied by name alone, it was dropped and the data crossed.
    const marked = Symbol('marked');
    const symbolic = await serverLoad(() => ({ [marked]: 1, ...counter() }))({});

    expect(symbolic[marked]).toBe(1);

    // Under the data, each container the page reads is the one the `load()`
    // returned, whatever it holds: copied, the page found neither the entries
    // an iterator of its own skips, nor its class's methods, nor its private
    // fields, nor a property beside the items of an array.
    class Catalog extends Map {
        *[Symbol.iterator]() {
            for (const [title, stock] of Map.prototype.entries.call(this)) if (stock > 0) yield [title, stock];
        }

        summary() {
            return `${this.size} titles`;
        }
    }

    class InStock extends Set {
        *[Symbol.iterator]() {
            for (const one of Set.prototype.values.call(this)) if (one !== 'guide') yield one;
        }
    }

    class Sorted extends Map {
        #order = ['guide', 'atlas'];

        *[Symbol.iterator]() {
            for (const title of this.#order) yield [title, this.get(title)];
        }
    }

    const listed = Object.defineProperty(Object.assign(['book'], { pageTotal: 42 }), 0, { get: () => 'book', enumerable: true, configurable: true });
    const containers = {
        catalog: new Catalog([['guide', 0], ['atlas', 3]]),
        selection: new InStock(['guide', 'atlas']),
        sorted: new Sorted([['atlas', 3], ['guide', counter()]]),
        listed
    };
    const collections = await serverLoad(() => containers)({});

    expect([
        Object.keys(containers).every((name) => collections[name] === containers[name]),
        collections.catalog.summary(),
        collections.selection.has('guide'),
        [...collections.sorted.keys()],
        [...collections.sorted].map(([title]) => title),
        collections.listed.pageTotal
    ]).toEqual([true, '2 titles', true, ['atlas', 'guide'], ['guide', 'atlas'], 42]);

    // And one object the data holds straight and in such a container is one
    // to the page: its getter run, the page read a copy of it straight, and
    // the original in the container.
    const current = {
        title: 'Atlas',
        get stock() {
            return 5;
        }
    };
    const selected = await serverLoad(() => ({ current, catalog: new Catalog([['Atlas', current]]), favorites: new InStock([current]) }))({});

    expect([selected.current === current, selected.catalog.get('Atlas') === selected.current, selected.favorites.has(selected.current)]).toEqual([true, true, true]);

    // A Map holding Python values crosses in the order its iterator walks it,
    // as devalue writes it: read off its own entries, it crossed in theirs.
    class Reversed extends Map {
        *[Symbol.iterator]() {
            yield* [...Map.prototype.entries.call(this)].reverse();
        }
    }

    const reversed = await serverLoad(() => ({ reversed: new Reversed([['guide', remote_lossy().reduced], ['atlas', remote_lossy().reduced]]) }))({});

    expect([...reversed.reversed.keys()]).toEqual(['atlas', 'guide']);


    // The dict of the data itself, a Python function's: as a Python `load()`'s.
    const whole = await serverLoad(() => remote_lossy())({});

    expect([seen(whole.reduced), seen(viaScript({ type: 'data', data: whole, uses: {} }).data.reduced)]).toEqual(['kept', 'kept']);

    // And a value no copy of could differ from is that value.
    const rows = await serverLoad(() => ({ rows: STORE.rows }))({});

    expect([pyBind(rows.rows) === $B.$getitem(pyBind(STORE), 'rows'), shown(viaJson({ data: rows }).data.rows)]).toEqual([true, 'list:[Point(1), Point(2)] cycle=False']);
});

// What a JavaScript `load()` keeps and returns at each request, empty at first
// and later holding Python values, is walked as it is at each return: its page
// reads their copies, though the store was found once holding none.
test('a JavaScript load() is walked at each return, whatever it held before', async () => {
    const seen = (one) => String($B.$getattr(pyBind(one), 'seen'));
    const state = { items: [] };
    const load = serverLoad(() => state);
    const first = await load({});

    expect([first.items === state.items, JSON.stringify(viaScript({ type: 'data', data: first, uses: {} }).data)]).toEqual([true, '{"items":[]}']);

    // Another request.
    await new Promise((done) => setTimeout(done));
    state.items.push(remote_lossy().reduced, remote_lossy().reduced);

    const filled = await load({});
    const browser = viaScript({ type: 'data', data: filled, uses: {} }).data;

    expect([...filled.items, ...browser.items].map(seen)).toEqual(['kept', 'kept', 'kept', 'kept']);
});

// Read once SvelteKit has it, which awaits what a `load()` returns: a write a
// microtask of the `load()` made to its result was missed, the page rendered
// first showing what it held before, and a navigation to it, which SvelteKit
// writes later, what it held after.
test('what a JavaScript load() returns is read once SvelteKit awaits it', async () => {
    const returned = { label: 'pear', one, two };
    const data = await serverLoad(() => (queueMicrotask(() => (returned.label = 'fig')), returned))({});

    expect([data.label, data.two.list === data.one.list]).toEqual(['fig', true]);

    // And a Python one's, a write queued before SvelteKit reads it.
    const store = pyBind(STORE);

    queueMicrotask(() => $B.$setitem(store, 'label', 'fig'));
    try {
        expect((await routeServerLoad(stored, 'stored — transport')({})).label).toBe('fig');
    } finally {
        $B.$getattr(store, 'pop')('label');
    }
});

// A cycle of JavaScript containers around Python values, an entry and a
// neighbour pointing back at it, comes out one graph again whatever the order
// it was made in: met before the entry's own values, the neighbour held none,
// stayed the object it was and pointed back at the entry of before.
test.for([
    ['JSON', viaJson],
    ['the page’s script', viaScript]
])('a cycle of JavaScript containers around Python values is one graph again, in either order, by %s', async ([, via]) => {
    const made = (linkFirst) => {
        const entry = {};
        const neighbour = { back: entry };

        if (linkFirst) entry.next = neighbour;
        entry.one = one;
        entry.two = two;
        if (!linkFirst) entry.next = neighbour;
        return { entry };
    };
    const read = ({ entry }) => [entry.next.back === entry, entry.next.back.one === entry.one, entry.two.list === entry.one.list];

    for (const linkFirst of [true, false]) {
        const server = await serverLoad(() => made(linkFirst))({});

        expect([read(server), read(via({ type: 'data', data: server, uses: {} }).data)]).toEqual([
            [true, true, true],
            [true, true, true]
        ]);
    }
});

// A module that binds its `load` again is served the one bound at each call,
// as SvelteKit reads the module's export at each request, one it binds only
// later too; a falsy one is skipped. As SvelteKit's analysis of the build runs
// the module (`analysed`), one `undefined` is none, so a page asks no data at
// each navigation (`has_server_load`), and one not bound yet, an import in a
// cycle whose read throws, is relayed.
test('a JavaScript server load() bound again is the one called next', async () => {
    let bound = () => {
        bound = () => ({ turn: 'second' });
        return { turn: 'first' };
    };
    const load = liveLoad(() => bound);
    const turns = [];

    for (let at = 0; at < 3; at++) turns.push((await load({})).turn);
    expect(turns).toEqual(['first', 'second', 'second']);
    bound = null;
    expect(await load({})).toBeUndefined();

    let later;
    const late = liveLoad(() => later);

    expect(await late({})).toBeUndefined();
    later = () => ({ turn: 'enabled' });
    expect((await late({})).turn).toBe('enabled');

    let ready = false;
    const cycled = liveLoad(() => {
        if (!ready) throw new ReferenceError("Cannot access 'load' before initialization");
        return () => ({ turn: 'bound' });
    }, true);

    ready = true;
    expect([liveLoad(() => undefined, true), typeof liveLoad(() => null, true), (await cycled({})).turn]).toEqual([undefined, 'function', 'bound']);
});

// A hole of a sparse array stays one, and a slot written `undefined` a slot,
// which `reduce` and `in` tell apart: filled, the array was walked two slots
// more, on the server's page and in the browser alike.
test.for([
    ['JSON', viaJson],
    ['the page’s script', viaScript]
])('a sparse array holding Python values keeps its holes, by %s', async ([, via]) => {
    const sparse = new Array(5);
    const slots = (array) => [array.length, Object.keys(array).join(' '), array.reduce((count) => count + 1, 0)];

    sparse[1] = one;
    sparse[3] = two;
    sparse[4] = undefined;

    const server = await serverLoad(() => ({ sparse }))({});
    const browser = via({ type: 'data', data: { sparse }, uses: {} }).data;

    expect([slots(server.sparse), slots(browser.sparse)]).toEqual([
        [5, '1 3 4', 3],
        [5, '1 3 4', 3]
    ]);
    expect(browser.sparse[3].list).toBe(browser.sparse[1].list);
});

// What a JavaScript `load()` returns, on a request for its data, read once as
// devalue reads it: the walk looking for Python values read each property
// before devalue did, and a getter counting its reads, at the top, deeper, or
// in an item of a Map or a Set, showed `ticket 2` where SvelteKit shows
// `ticket 1`. Read by its descriptors, the walk calls no getter, and copies
// nothing: copied, a row a Map and a Set held too was no longer their key or
// their member, and a getter that deleted a field failed the navigation. And
// a Map or a Set read by their own methods, no iterator of theirs called.
test('a getter of what a load() returns is read once on a request for its data, as devalue reads it', async () => {
    const counted = { reads: 0, inner: 0, keyed: 0, member: 0, grouped: 0, map: 0, set: 0 };
    const iterated = (collection, name) => {
        const own = collection[Symbol.iterator].bind(collection);

        collection[Symbol.iterator] = () => {
            counted[name] += 1;
            return own();
        };
        return collection;
    };
    const getter = (name) => ({
        get ticket() {
            counted[name] += 1;
            return `${name} ${counted[name]}`;
        }
    });
    const shared = { label: 'shared' };
    const nested = Object.assign(getter('inner'), { shared });
    const keyed = getter('keyed');
    const member = getter('member');
    const data = {
        get ticket() {
            counted.reads += 1;
            return `reads ${counted.reads}`;
        },
        get title() {
            delete this.draft;
            return 'title';
        },
        draft: 'unsaved',
        nested,
        rows: [shared, , nested],
        shared,
        index: new Map([[shared, 'picked'], [keyed, 'keyed']]),
        marked: new Set([shared, member]),
        // Among Python values, which cross as one group.
        values: Object.assign(getter('grouped'), { one, two }),
        labels: iterated(new Map([['k', 'v']]), 'map'),
        tags: iterated(new Set(['t']), 'set')
    };

    data.self = data;

    const crossed = viaJson(await serverLoad(() => data)({ isDataRequest: true }));

    expect([
        counted,
        crossed.ticket,
        crossed.nested.ticket,
        crossed.rows[0] === crossed.shared,
        crossed.nested.shared === crossed.shared,
        Object.hasOwn(crossed.rows, 1),
        crossed.rows[2] === crossed.nested,
        crossed.self === crossed,
        crossed.index.get(crossed.shared),
        crossed.marked.has(crossed.shared),
        crossed.title,
        [crossed.values.ticket, crossed.values.two.list === crossed.values.one.list]
    ]).toEqual([
        { reads: 1, inner: 1, keyed: 1, member: 1, grouped: 1, map: 1, set: 1 },
        'reads 1',
        'inner 1',
        true,
        true,
        false,
        true,
        true,
        'picked',
        true,
        'title',
        ['grouped 1', true]
    ]);
});

// Its holes written as devalue writes an array's own, a count of them where
// they are many: each was a node of its own, and an array of 7 200 slots
// holding two Python values crossed as 64 KB where JavaScript's took 151 bytes.
test('a sparse array holding Python values crosses its holes as devalue writes them', () => {
    const written = (length) => {
        const sparse = new Array(length);

        sparse[180] = one;
        sparse[700] = two;
        return devalue.stringify({ sparse }, { svelthon: encode });
    };
    const [small, large] = [written(720), written(7200)];
    const back = devalue.parse(large, { svelthon: decode }).sparse;

    expect([large.length - small.length, back.length, Object.keys(back).join(' '), back[700].list === back[180].list]).toEqual([1, 7200, '180 700', true]);

    // Walked by the indices it holds, as devalue walks them, and made again as
    // devalue makes a sparse array: each slot was asked for, on the server and
    // in the browser, and a node of a hundred million slots, fifty bytes from
    // the browser, was walked slot by slot.
    const sparse = [];

    sparse[100] = one;
    sparse[200_000] = two;

    const owned = vi.spyOn(Object, 'hasOwn');
    const crossed = devalue.parse(devalue.stringify({ sparse }, { svelthon: encode }), { svelthon: decode }).sparse;
    const slots = owned.mock.calls.length;

    owned.mockRestore();

    const far = rebuilt(devalue.parse('[[-7,100000001,0,1,100000000,2],"a",[3,4],"j",5]'), []);

    expect([slots < 1000, crossed.length, Object.keys(crossed).join(' '), far.length, Object.keys(far).join(' '), far[99_999_999]]).toEqual([
        true,
        200_001,
        '100 200000',
        100_000_000,
        '99999999',
        5
    ]);
});

// A JavaScript container around Python values crosses as SvelteKit writes it
// with the application's own transport after ours: one its transporters write,
// a subclass of Map, made again by their decoder, on the server's page, in the
// browser and with no engine there; an object with no prototype with none; and
// what the values share shared still, across the two.
class Ledger extends Map {
    label() {
        return `ledger:${this.size}`;
    }
}

const ledgers = { Ledger: { encode: (value) => value instanceof Ledger && [...value], decode: (entries) => new Ledger(entries) } };

// As SvelteKit's `init_transport` writes and reads with them: what the server
// writes, and what the browser reads of it.
const kitWays = (given) => {
    const all = { svelthon: { encode, decode }, ...given };
    const encoders = Object.fromEntries(Object.entries(all).map(([key, one]) => [key, one.encode]));
    const decoders = Object.fromEntries(Object.entries(all).map(([key, one]) => [key, one.decode]));
    const replacer = (thing) => {
        for (const key of Object.keys(all)) {
            const made = all[key].encode(thing);

            if (made) return `app.decode('${key}', ${devalue.uneval(made, replacer)})`;
        }
    };

    return {
        JSON: [(value) => devalue.stringify(value, encoders), (text) => devalue.parse(text, decoders)],
        script: [(value) => devalue.uneval(value, replacer), (text) => new Function('app', `return ${text}`)({ decode: (key, made) => decoders[key](made) })]
    };
};

test.for(['JSON', 'script'])('a JavaScript container around Python values crosses as the application’s transport writes it, by %s', async (way) => {
    const read = ({ ledger, table }) => [
        ledger instanceof Ledger && ledger.label(),
        Object.getPrototypeOf(table),
        Object.keys(table).join(' '),
        ledger.get('a') === table.a,
        ledger.get('b').list === table.a.list
    ];
    const [write, readBack] = kitWays(ledgers)[way];
    const codec = globalThis[CODEC];
    const expected = ['ledger:2', null, 'a b', true, true];

    applicationTransport(ledgers);
    try {
        const server = await serverLoad(() => ({ ledger: new Ledger([['a', one], ['b', two]]), table: Object.assign(Object.create(null), { a: one, b: two }) }))({});
        const written = write({ type: 'data', data: server, uses: {} });

        expect(read(server)).toEqual(expected);
        expect(read(readBack(written).data)).toEqual(expected);

        // And written as SvelteKit writes an action's answer, no `load()` before.
        expect(read(readBack(write({ data: { ledger: new Ledger([['a', one], ['b', two]]), table: { __proto__: null, a: one } } })).data)).toEqual(['ledger:2', null, 'a', true, true]);

        delete globalThis[CODEC];
        try {
            expect(read(readBack(written).data)).toEqual(expected);
        } finally {
            globalThis[CODEC] = codec;
            codecLoaded();
        }
    } finally {
        applicationTransport({});
    }
});

// What a page with no engine reads beside an instance whose own state holds a
// list the data holds too is that same list, written once.
test('a copy with no engine shares what an instance’s own state shares with the data', async () => {
    const data = await routeServerLoad(kept, 'kept — transport')({});
    const made = devalue.stringify({ type: 'data', data, uses: {} }, { svelthon: encode });
    const codec = globalThis[CODEC];
    let same;

    delete globalThis[CODEC];

    try {
        const copy = devalue.parse(made, { svelthon: decode }).data;

        same = copy.a === copy.g.items;
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    expect([same, made.includes('left out')]).toEqual([true, false]);
});

// An action's answer, a `fail()`'s among them, read by the page on the server
// as the browser reads it.
test('an action’s answer is read on the server as the browser reads it, a fail()’s too', async () => {
    const relayed = routeActions(pyBind(actions), 'actions — transport');
    const seen = (form) => String($B.$getattr($B.$getitem(pyBind(form), 'reduced'), 'seen'));
    const answer = await relayed.lossy({});
    const failed = await routeActions({ refused: () => ({ status: 400, data: lossy({}) }) }, 'refused — transport').refused({});

    expect([seen(answer), seen(viaScript({ form: answer }).form), seen(failed.data)]).toEqual(['kept', 'kept', 'kept']);
});

// The answer a page holds after a form's POST, decoded at hydration before the
// codec is there and first read by Python in the page's template: rebuilt in
// that reaction, a `__setstate__` filling its instance through `self.__dict__`
// was a write Svelte refused, and the page an error.
test('an action’s answer first read in a template is rebuilt outside its reaction', async () => {
    const answer = await routeActions(pyBind(actions), 'actions — transport').loaded({});
    const made = devalue.stringify({ form: answer }, { svelthon: encode });
    const codec = globalThis[CODEC];
    let form;

    delete globalThis[CODEC];

    try {
        ({ form } = devalue.parse(made, { svelthon: decode }));
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    const target = document.body.appendChild(document.createElement('div'));

    mount(FormAnswer, { target, props: { form } });
    flushSync();
    expect(target.textContent).toBe('Loaded:Loaded(3, True)');
    target.remove();
});

// A remote function of a `.remote.py`: SvelteKit takes, of what the Python
// function answers, what the browser reads, each answer of a batched query's
// resolver and each value a live query yields included; an answer pickle will
// not carry stays itself, for SvelteKit to refuse.
test('a remote function hands SvelteKit what the browser reads of each answer', async () => {
    const declared = (fn) => fn;

    declared.batch = (fn) => fn;
    declared.live = (fn) => fn;

    const query = remoteHelper(declared);
    const seen = (answer) => String($B.$getattr($B.$getitem(pyBind(answer), 'reduced'), 'seen'));
    const resolve = await query.batch(remote_batch)([7]);
    const yielded = [];

    for await (const one of query.live(remote_live)()) yielded.push(seen(one));

    expect([seen(await query(remote_lossy)()), seen(await resolve(7, 0)), ...yielded]).toEqual(['kept', 'kept', 'kept']);
    expect(typeof (await query(remote_hook)()).hook).toBe('function');

    // In a remote request no page of the server reads the answer, written as
    // pickle writes it; and a function of JavaScript's, a validator, is left
    // as it is.
    const validator = () => true;
    const [kept, remote] = remoteHelper((validate, fn) => [validate, fn], () => true)(validator, remote_lossy);

    expect([kept === validator, seen(await remote())]).toEqual([true, 'changed']);
});

// SvelteKit renders the page with an action's answer, then writes the answer
// out: the browser reads what the action returned, an iterator the page walked
// where it stood when it was returned.
test('an action’s answer crosses as it was returned, whatever the page read of it first', async () => {
    const answer = await routeActions(pyBind(actions), 'actions — transport').default({});
    const shown = (form) => String(describe($B.$getitem(pyBind(form), 'zipped')));

    expect(shown(answer)).toBe("zip:[(2, 'b'), (3, 'c')]");
    expect(shown(viaScript({ form: answer }).form)).toBe("zip:[(2, 'b'), (3, 'c')]");
});

// An answer JavaScript edits before Python reads it, as a page's `enhance` may:
// Python reads what JavaScript left, a value replaced in its place, a key
// removed left out and one added after them, the others as they crossed.
test('an action’s answer JavaScript edited is, to Python, what JavaScript left of it', async () => {
    const answer = viaScript({ form: await routeActions(pyBind(actions), 'actions — transport').edited({}) }).form;

    answer.label = 'from client';
    delete answer.other;
    answer.added = 1;

    expect([answer.label, shown(answer)]).toEqual(['from client', "dict:{'label': 'from client', 'pair': (1, 2), 'added': 1}"]);
});

// What JavaScript writes there may lead back to the answer, itself or through
// another answer, and the server's answer may hold itself: Python reads the
// same dict at the end of each cycle.
test('an answer JavaScript linked back to itself is, to Python, one dict in a cycle', async () => {
    const answered = async (name) => viaScript({ form: await routeActions(pyBind(actions), 'actions — transport')[name]({}) }).form;
    const own = await answered('edited');
    const first = await answered('edited');
    const second = await answered('edited');
    const looped = await answered('looped');

    own.self = own;
    first.peer = second;
    second.peer = first;
    looped.label = 'from client';

    const read = (dict, key) => $B.$getitem(dict, key);
    const [mine, one, theirs] = [pyBind(own), pyBind(first), pyBind(looped)];

    expect([read(mine, 'self') === mine, read(read(one, 'peer'), 'peer') === one, read(theirs, 'me') === theirs, read(theirs, 'label')]).toEqual([
        true,
        true,
        true,
        'from client'
    ]);
});

// `page.data` read from Python before the page has read its own `data`: the
// same dict, as an argument and as an attribute Python reads off JavaScript's
// `page`.
test('SvelteKit’s merge read from Python before the page’s data is the dict of what its loads returned', async () => {
    const page = viaScript({ type: 'data', data: await routeLoad(load, 'load — transport')({}) }).data;
    const merged = { ...viaJson(await routeLoad(layout, 'layout — transport')({})), ...page };
    const expected = "dict:{'both': 'page', 'first': 2.0, 'top': 1.0, 'rows': (1, 2)}";

    expect([String(describe(merged)), String(data_of({ data: { ...merged } }))]).toEqual([expected, expected]);
});

// SvelteKit's plain object of the data is its view's, which lists an iterator,
// and so uses it up: the page reads that list, on the server and in the
// browser alike.
test('an iterator at the top of a load() is the list its view made, on both sides', async () => {
    const node = await routeLoad(walked, 'walked — transport')({});
    const browser = viaScript({ type: 'data', data: node }).data;

    for (const data of [routeData({ ...node }), routeData({ ...browser })]) {
        expect(String(describe($B.$getitem(data, 'zipped')))).toBe("list:[(2, 'b'), (3, 'c')] cycle=False");
        expect(String(describe($B.$getitem(data, 'numbers')))).toBe('list:[1, 2] cycle=False');
    }
});

// SvelteKit streams a coroutine's promise and writes its value apart once it
// comes: pickled, so that the page awaits in the browser what it awaited on the
// server, `1.0` a float, while JavaScript reads the number.
test('a coroutine at the top of a load() is awaited in the browser as on the server, its result as it was', async () => {
    const made = encode(await routeLoad(streamed, 'streamed — transport')({}));
    const [, key, [tag, promise]] = made[2];
    const arrived = structuredClone(await promise);
    const browser = decode(['p', made[1], ['d', key, [tag, Promise.resolve(arrived)]], made[3]]);

    expect(String(describe(await $B.$getitem(routeData({ ...browser }), 'later')))).toBe('float:1.0');
    expect(await browser.later).toBe(1);
});

// And one that comes while no engine is there: JavaScript's copy, which
// Python reads, once the engine loads, as the instance it stands for, as a
// value handed at once. Copied apart, it stayed a JavaScript object to Python.
test('a coroutine’s result that comes with no engine is JavaScript’s copy, which Python reads rebuilt', async () => {
    const made = encode(await routeLoad(streamed_point, 'streamed point — transport')({}));
    const [, key, [tag, promise]] = made[2];
    const arrived = structuredClone(await promise);
    const codec = globalThis[CODEC];
    let copy;

    delete globalThis[CODEC];

    try {
        copy = await decode(['p', made[1], ['d', key, [tag, Promise.resolve(arrived)]], made[3]]).later;
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    expect(copy).toEqual({ x: 7 });
    expect(String(describe(pyBind(copy)))).toBe('Point:Point(7)');
});

// The same with the engine there, the module of its class not run yet when it
// comes, a page whose other component loaded the engine: refused there, the
// promise a JavaScript page awaited was rejected.
test('a coroutine’s result that comes before its class is JavaScript’s copy, which Python reads rebuilt', async () => {
    const made = encode(await routeLoad(streamed_point, 'streamed point, class later — transport')({}));
    const [, key, [tag, promise]] = made[2];
    const arrived = structuredClone(await promise);
    const module = String($B.$getattr(Point, '__module__'));
    const home = $B.imported[module];
    let copy;

    delete $B.imported[module];

    try {
        copy = await decode(['p', made[1], ['d', key, [tag, Promise.resolve(arrived)]], made[3]]).later;
    } finally {
        $B.imported[module] = home;
    }

    expect(copy).toEqual({ x: 7 });
    expect(String(describe(pyBind(copy)))).toBe('Point:Point(7)');
});

test('a value no engine can rebuild yet is JavaScript’s copy, which Python reads rebuilt', () => {
    const made = devalue.stringify({ value: viewOrSelf($B.$getitem(pyBind(values()), 'point')) }, { svelthon: encode });
    const codec = globalThis[CODEC];

    delete globalThis[CODEC];

    let copy;

    try {
        copy = devalue.parse(made, { svelthon: decode }).value;
    } finally {
        globalThis[CODEC] = codec;
    }

    expect(copy).toEqual({ x: 3 });

    // The codec there, Python reads the copy as the instance it stands for.
    codecLoaded();
    expect(String(describe(pyBind(copy)))).toBe('Point:Point(3)');
});

// The data of a `load()` JavaScript read with no engine, as SvelteKit merges
// it: each of its values Python reads as the value it stands for, one handed
// apart as a prop and the merged data alike, an alias the same instance.
test('the values of a load() read with no engine are, to Python, the values they stand for', async () => {
    const made = encode(await routeLoad(pointed, 'pointed — transport')({}));
    const codec = globalThis[CODEC];
    let item;
    let pair;
    let merged;

    delete globalThis[CODEC];

    try {
        const top = decode(made);

        [item, pair, merged] = [top.item, top.pair, { ...top }];
    } finally {
        globalThis[CODEC] = codec;
    }

    codecLoaded();

    const data = routeData(merged);
    const read = (key) => $B.$getitem(data, key);

    expect([shown(item), shown(pair), String(describe(data))]).toEqual([
        'Point:Point(7)',
        'tuple:(Point(7), 1)',
        "dict:{'item': Point(7), 'same': Point(7), 'pair': (Point(7), 1), 2: [Point(7)]}"
    ]);
    expect([pyBind(item) === read('item'), read('same') === read('item'), $B.$getitem(read('pair'), 0) === read('item')]).toEqual([
        true,
        true,
        true
    ]);
});

// JavaScript has no complex: its two parts, the view a reader on the server is
// handed and the copy a page with no engine reads alike, a subclass's too.
test.for([
    ['complex', { real: 1, imag: -2 }],
    ['money', { real: 3, imag: 4 }]
])('a %s is its two parts to JavaScript, on the server and in the copy alike', ([key, parts]) => {
    const view = viewOrSelf($B.$getitem(pyBind(values()), key));
    const made = devalue.stringify({ value: view }, { svelthon: encode });
    const codec = globalThis[CODEC];

    delete globalThis[CODEC];

    try {
        expect([view, devalue.parse(made, { svelthon: decode }).value]).toEqual([parts, parts]);
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }
});

// And one complex held in several places is one copy, as a list is: a page
// looking it up among the others found it on the server and nowhere after.
test('a complex held in several places is one copy to a page with no engine, another of its value another', () => {
    const made = devalue.stringify({ value: viewOrSelf(pyBind(shared_complex())) }, { svelthon: encode });
    const codec = globalThis[CODEC];

    delete globalThis[CODEC];

    try {
        const { selected, samples, again } = devalue.parse(made, { svelthon: decode }).value;

        expect([samples.indexOf(selected), again === selected, samples[1] === selected, samples[1]]).toEqual([0, true, false, { real: 1, imag: -2 }]);
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }
});

// What a page with no engine reads of an instance of a builtin's subclass is
// what a reader on the server is handed, whatever its class hands over to
// rebuild it: a `__getnewargs__` or a `__reduce__` of its own.
test('an instance of a builtin’s subclass reads with no engine as on the server, whatever its class hands over', () => {
    const shape = (one) =>
        one instanceof Set || one instanceof Uint8Array || Array.isArray(one)
            ? `${one.constructor.name}[${[...one].join(',')}]`
            : typeof one === 'object'
              ? JSON.stringify(one)
              : `${typeof one}:${one}`;
    const keys = ['ownprice', 'tags', 'blob', 'rows', 'money'];
    const dict = pyBind(values());
    const made = devalue.stringify({ value: __brycomp_pybridge.bound(dict) }, { svelthon: encode });
    const codec = globalThis[CODEC];
    let copies;

    delete globalThis[CODEC];

    try {
        const top = devalue.parse(made, { svelthon: decode }).value;

        copies = keys.map((key) => shape(top[key]));
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    expect(copies).toEqual(keys.map((key) => shape(__brycomp_pybridge.bound(dict)[key])));
});

// A page with no engine reads a dict's entries as its own properties, a
// `__proto__` among them, under the names the server's view gives them, and an
// instance with slots by its slots, as the view shows it.
test('a copy with no engine holds what the server’s view shows: its own entries, their names, an instance’s slots', () => {
    const dict = pyBind(values());
    const made = devalue.stringify({ value: __brycomp_pybridge.bound(dict) }, { svelthon: encode });
    const view = __brycomp_pybridge.bound(dict);
    const codec = globalThis[CODEC];
    let box;
    let names;
    let slotted;

    delete globalThis[CODEC];

    let dispatch;

    try {
        const top = devalue.parse(made, { svelthon: decode }).value;

        [box, names, slotted, dispatch] = [top.box, Object.keys(top.composite), { ...top.slotted }, Object.keys(top.dispatch)];
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    expect([Object.keys(box), Object.hasOwn(box, '__proto__'), box.inherited]).toEqual([['__proto__', 'safe'], true, undefined]);
    expect(names).toEqual(Object.keys(view.composite));
    expect(slotted).toEqual({ x: 3, y: 6 });
    expect({ ...view.slotted }).toEqual({ x: 3, y: 6 });
    expect([dispatch, Object.keys(view.dispatch)]).toEqual([
        ['int', 'Point', 'describe', 'len', 'Ellipsis'],
        ['int', 'Point', 'describe', 'len', 'Ellipsis']
    ]);
});

// And what the node does not carry, the server writes beside it as the view of
// the value the browser rebuilds shows it, the value the server's page reads
// too: an instance whose own reduction or state leaves out a field, an
// exception, a slice; Ellipsis is nothing on either side. What pickle names, a
// singleton, crosses by its name alone.
test('a copy with no engine reads what the server’s page reads of the value pickle carries', () => {
    const keys = ['reduced', 'stated', 'oops', 'cut', 'dots'];
    const shape = (one) => (one === undefined ? 'undefined' : JSON.stringify(one));
    const dict = pyBind(values());
    const rebuilt = __brycomp_pybridge.bound(unpickled(pickled(dict)));
    const made = devalue.stringify({ value: __brycomp_pybridge.bound(dict) }, { svelthon: encode });
    const codec = globalThis[CODEC];
    let copies;
    let single;

    delete globalThis[CODEC];

    try {
        const top = devalue.parse(made, { svelthon: decode }).value;

        [copies, single] = [keys.map((key) => shape(top[key])), top.single];
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    expect(copies).toEqual(keys.map((key) => shape(rebuilt[key])));
    expect(copies).toEqual(['{"x":4,"seen":"kept"}', '{"a":1}', '{"args":["bad",2],"code":404}', '{"start":1,"step":2}', 'undefined']);
    expect([typeof single, single.name]).toEqual(['function', 'SINGLE']);
});

// And what the author's code makes of a value as it is rebuilt: a
// `__setstate__` that adds an attribute, a `__setitem__` that names a key anew.
test('a copy with no engine reads what the author’s code made of the value as it was rebuilt', () => {
    const made = devalue.stringify({ value: __brycomp_pybridge.bound(pyBind(hooked())) }, { svelthon: encode });
    const codec = globalThis[CODEC];
    let copies;

    delete globalThis[CODEC];

    try {
        const top = devalue.parse(made, { svelthon: decode }).value;

        copies = [JSON.stringify(top.loaded), JSON.stringify(top.upper)];
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    expect(copies).toEqual(['{"x":3,"loaded":true}', '{"A":1,"B":2}']);
});

// What only the engine runs, a page with no engine holds as a function of the
// name the server's reader sees, which says so when it is called.
test('a function, a class, a bound method or a callable instance is a function of its name with no engine', () => {
    const keys = ['function', 'klass', 'method', 'called', 'builtin'];
    const dict = pyBind(callables());
    const view = __brycomp_pybridge.bound(dict);
    const made = devalue.stringify({ value: view }, { svelthon: encode });
    const codec = globalThis[CODEC];
    let copies;

    delete globalThis[CODEC];

    try {
        const top = devalue.parse(made, { svelthon: decode }).value;

        copies = Object.fromEntries(keys.map((key) => [key, top[key]]));
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    expect(keys.map((key) => typeof copies[key])).toEqual(keys.map(() => 'function'));
    expect(keys.map((key) => copies[key].name)).toEqual(['describe', 'Gauge', 'Gauge.read', 'Gauge.__call__', 'len']);
    expect(['function', 'method', 'called', 'builtin'].map((key) => view[key].name)).toEqual(['describe', 'Gauge.read', 'Gauge.__call__', 'len']);
    expect(() => copies.method()).toThrow(/`Gauge.read` is Python's, and this page runs no Python/);
});

// And each of a `load()`'s own, which a page with no engine handed a component
// of Python loaded later: the callable it stands for, as an object is the
// value. Left a JavaScript function, each failed when called.
test('a callable a load() hands a page with no engine is, to Python, the callable it stands for', async () => {
    const made = encode(await routeLoad(callables_load, 'callables — transport')({}));
    const codec = globalThis[CODEC];
    let copies;

    delete globalThis[CODEC];

    try {
        const top = decode(made);

        copies = { function: top.function, klass: top.klass, method: top.method, called: top.called, builtin: top.builtin };
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }

    const call = (key, ...args) => $B.$call(pyBind(copies[key]), ...args);

    expect([
        String(call('function', 1)),
        $B.$call($B.$getattr(call('klass', 5), 'read')),
        call('method'),
        call('called'),
        call('builtin', $B.$list([1, 2]))
    ]).toEqual(['int:1', 5, 2, 3, 2]);
});

test('JavaScript’s own values are devalue’s, and so is a promise, which SvelteKit streams', () => {
    expect(encode({ a: 1 })).toBeUndefined();
    expect(encode([1, 2])).toBeUndefined();
    expect(encode(Promise.resolve(1))).toBeUndefined();
    expect(encode(1)).toBeUndefined();
    expect(encode('a')).toBeUndefined();
});

// One memo per serialisation: SvelteKit serialises each node's data as its
// `load` ends, and a step of another node's `load` may write a value both hold
// between two of them in one turn. Written, itself or a value inside it, it
// crosses as it is now, where the second crossed as the first had.
test('a value written between two serialisations of one turn crosses as it is now', () => {
    const shared = $B.empty_dict();
    const row = $B.empty_dict();
    const crossed = () => devalue.stringify({ data: viewOrSelf(shared) }, { svelthon: encode });

    $B.$setitem(shared, 'user', 'Alice');
    $B.$setitem(shared, 'row', row);
    $B.$setitem(row, 'n', 'one');

    const first = crossed();

    $B.$setitem(shared, 'user', 'Bob');

    const second = crossed();

    $B.$setitem(row, 'n', 'two');

    const third = crossed();

    expect([first, second, third].map((one) => ['Alice', 'Bob', 'one', 'two'].filter((word) => one.includes(`"${word}"`)))).toEqual([
        ['Alice', 'one'],
        ['Bob', 'one'],
        ['Bob', 'two']
    ]);
});

// And a container of JavaScript's written between two of them, which no write
// of Python's tells: the two Python values it then holds cross together, where
// the second read it as holding one. A serialisation is one walk of devalue's,
// which meets each object once, all under its first: SvelteKit's envelope
// around a node's data, a chunk it streams, `[value]`, a value met again, each
// begins another, which asks what a container holds anew.
test.for([
    ["a node's data, in SvelteKit's envelope", (box) => devalue.stringify({ type: 'data', data: box, uses: {} }, { svelthon: encode })],
    [
        'a chunk SvelteKit streams',
        (box) =>
            devalue.uneval([box], (thing) => {
                const made = encode(thing);

                return made === undefined ? undefined : made[0] === 'J' ? 'grouped' : 'python';
            })
    ],
    ['the same container, met again', (box) => (encode(box)?.[0] === 'J' ? 'grouped' : 'alone')]
])('a JavaScript container written between two serialisations of one turn crosses as it is now: %s', ([, crossed]) => {
    const [first, second] = [$B.empty_dict(), $B.empty_dict()];
    const box = { a: viewOrSelf(first) };
    const grouped = (text) => /"J"|grouped/.test(text);
    const before = crossed(box);

    box.b = viewOrSelf(second);
    expect([grouped(before), grouped(crossed(box))]).toEqual([false, true]);
});

// And what the application's transporters write of an object of JavaScript's
// is asked anew too: the second serialisation crossed the label the first had
// written, beside the Python values the object shares a list with.
class Labelled {
    constructor(label, payload) {
        Object.assign(this, { label, payload });
    }
}

const labelled = { Labelled: { encode: (value) => value instanceof Labelled && [value.label, value.payload], decode: ([label, payload]) => new Labelled(label, payload) } };

test.for(['JSON', 'script'])('an object the application’s transport writes, written between two serialisations of one turn, crosses as it is now, by %s', (way) => {
    const [write, readBack] = kitWays(labelled)[way];
    const chosen = new Labelled('pear', one);
    const crossed = () => {
        const data = readBack(write({ chosen, two }));

        return [data.chosen.label, data.chosen.payload.list === data.two.list];
    };

    applicationTransport(labelled);
    try {
        const before = crossed();

        chosen.label = 'fig';
        expect([before, crossed()]).toEqual([
            ['pear', true],
            ['fig', true]
        ]);
    } finally {
        applicationTransport({});
    }
});

// Asked once in a walk, at its root as anywhere else, as devalue asks it: an
// object at the root was asked three times, before the walk's memo was there,
// and an encoder numbering its calls wrote its third answer.
test.for(['JSON', 'script'])('the application’s transport is asked once of an object at the root of a serialisation, by %s', (way) => {
    let calls = 0;
    const counted = { Labelled: { ...labelled.Labelled, encode: (value) => value instanceof Labelled && [`edition ${(calls += 1)}`, value.payload] } };
    const [write, readBack] = kitWays(counted)[way];

    applicationTransport(counted);
    try {
        const data = readBack(write(new Labelled('pear', [one, two])));

        expect([calls, data.label, data.payload[0].list === data.payload[1].list]).toEqual([1, 'edition 1', true]);
    } finally {
        applicationTransport({});
    }
});

// What the browser sends a remote function is decoded on the server, and devalue
// lets it send any shape, a cycle among them. One the encoder never writes is
// refused as malformed, the codec there or not: a signature or a wrapper around
// itself overflowed the stack, a top's names that were no list of strings, or
// not its dict's keys, read whatever the names said off whatever the top held,
// a number's prototype among them, and a group's values that were no list were
// spread as the characters of a string.
const looped = (tag, at = 1) => {
    const made = [tag];

    made[at] = made;

    return made;
};
const outcome = (run) => {
    try {
        run();
        return 'passed';
    } catch (error) {
        return /malformed ('[^']*' )?value/.test(error.message) ? 'refused' : `${error.constructor.name}: ${error.message}`;
    }
};
const withoutCodec = (run) => {
    const codec = globalThis[CODEC];

    delete globalThis[CODEC];
    try {
        return run();
    } finally {
        globalThis[CODEC] = codec;
        codecLoaded();
    }
};
const emptyDict = () => pickled($B.empty_dict());

// A node of a million slots, all holes past its tag, as devalue makes one of
// fifty bytes the browser sends: each hole was walked, a top's names written
// a million times, a list made of a million `undefined`, the server held
// half a second, and a hundred million ran it out of memory. The encoder
// writes holes only in a group's shape of an array (`rebuilt`).
const holey = (tag) => {
    const made = new Array(1_000_000);

    if (tag !== undefined) made[0] = tag;
    return made;
};

test.each([
    ['a signature around itself', () => decode(looped('k'))],
    ['a top whose names hold holes', () => decode(['p', holey(), ['d'], 0])],
    ...['l', 't', 'S'].map((tag) => [`a '${tag}' holding holes`, () => decode(holey(tag))]),
    ['a top around itself', () => decode(looped('p', 2))],
    ['a top whose names are no list', () => decode(['p', 'not-array', emptyDict(), 0])],
    ['a top whose names are not its keys', () => decode(['p', ['constructor'], emptyDict(), 0]).constructor],
    ['a top that is no dict', () => decode(['p', ['toFixed'], 42, 0]).toFixed],
    ['a group whose values are no list', () => decode(['J', ['a', ['@', 0]], 'abc'])]
])('%s is refused as malformed', (name, run) => {
    expect(outcome(run)).toBe('refused');
});

// Every node of the copy, as the encoder writes it: one met again while it is
// being copied, an instance's plain value or a group's values holding itself,
// and one of a shape the encoder never writes.
test.each([
    ['a wrapper around itself', () => decode(looped('='))],
    ['a group whose values wrap themselves', () => decode(['J', ['a', ['@', 0]], looped('=')])],
    ['a group whose values are itself', () => decode(looped('J', 2))],
    ["an instance's plain value that is itself", () => decode(looped('n', 8))],
    ["a reduced value's plain value that is itself", () => decode(looped('r', 7))],
    ['a top that is no dict', () => decode(['p', ['a'], null, 0]).a],
    ['bytes that are none', () => decode(['b', null])],
    ['a name that is no string', () => decode(['g', 'builtins', ['l']])],
    ['a float that is no number', () => decode(['l', ['f', 'x']])],
    ['a node whose tag the encoder never writes', () => decode(['l', ['?', 1]])],
    ['a node whose tag is no string', () => decode(looped(Object.create(null)))],
    // A coroutine's result that is no promise, itself here: decoded again at
    // each turn, for ever.
    ["a coroutine's result that is itself", () => decode(looped('a'))],
    ['a key named by no string', () => decode(['d', ['g', 'm', Object.create(null)], 1])],
    ['a key no string writes', () => decode(['d', ['j', { toString: null, valueOf: null }], 1])],
    // As the codec reads a top, a dict named by its keys, and a group, its
    // values a list: before it, the names were matched to the values by their
    // place, the keys never read, and a group's values that were no list none.
    ['a top whose names are not its keys', () => decode(['p', ['admin'], ['d', 'guest', true], 0]).admin],
    ['a top with fewer keys than names', () => decode(['p', ['a', 'b'], ['d', 'a', 1], 0]).a],
    // A hole for its value, read as `undefined` where the rest of the copy
    // refuses a hole.
    ['a top whose dict holds a hole', () => decode(['p', ['a'], Object.assign(new Array(3), { 0: 'd', 1: 'a' }), 0]).a],
    ['a top whose key is a node the encoder never writes', () => decode(['p', ['a'], ['d', ['Z_bad'], 42], 0]).a],
    ['a group whose values are no list', () => decode(['J', ['o', 'ok', ['j', 1]], 123])],
    ['a top whose names hold holes', () => decode(['p', holey(), ['d'], 0])],
    ...['l', 't', 's', 'S', 'd'].map((tag) => [`a '${tag}' holding holes`, () => decode(holey(tag))]),
    ['bytes holding holes', () => decode(['b', holey()])],
    ["an instance's items holding holes", () => decode(['n', null, null, null, null, holey()])],
    ["an instance's entries holding holes", () => decode(['n', null, null, null, null, null, holey()])],
    ["an instance's state holding holes", () => decode(['n', null, null, null, holey('t')])],
    ['a group whose values hold holes', () => decode(['J', ['a'], holey('l')])]
])('%s is refused as malformed before the codec is there', (name, run) => {
    expect(withoutCodec(() => outcome(run))).toBe('refused');
});

// A key that is JavaScript's object of no prototype, which `String` cannot
// write, names the entry as the plain copy of it is written.
test('a key of no prototype names its entry before the codec is there', () => {
    expect(withoutCodec(() => Object.keys(decode(['d', ['j', Object.create(null)], 1])))).toEqual(['[object Object]']);
});

test('an instance of a class only the server has is refused there, with the module named', () => {
    __brycomp_pybridge.serverModule('transport_vault');

    expect(() => devalue.stringify({ value: viewOrSelf($B.$call(pyBind(Vault))) }, { svelthon: encode })).toThrow(
        /`transport_vault` is a module of the server alone/
    );
});

