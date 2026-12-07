import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import KeyedRowsReader from './fixtures/KeyedRowsReader.svelte';
import PairReader from './fixtures/PairReader.svelte';
import ChosenReader from './fixtures/ChosenReader.svelte';
import { store } from './fixtures/shared_rows.svelte.py';
import { model, watch, echo } from './fixtures/store_echo.svelte.js';

// What JavaScript hands a store is kept as it was handed, and made Python's
// whole at the first read of the name, by a page or by Python, as a write into
// Python's data makes it: from then on there is one value, Python's, which a
// page reads and writes through its view.

// Python's read changes nothing a page holds: the rows a page read are the
// views of Python's own, the same objects whoever reads, so a field keyed by
// its row keeps its node and what was typed in it when the list is written
// again.
test('a page keeps its rows, and a keyed field what was typed, after Python reads them', () => {
    const target = document.body.appendChild(document.createElement('div'));

    store.rows = [{ n: 1 }];
    mount(KeyedRowsReader, { target });
    flushSync();

    const field = target.querySelector('input');
    const rows = store.rows;
    const row = store.rows[0];

    field.value = 'draft';
    expect(store.size()).toBe(1);

    const kept = [store.rows === rows, store.rows[0] === row];

    store.rows = [...store.rows];
    flushSync();

    const now = target.querySelector('input');

    expect([...kept, store.rows[0] === row, now === field, now.value]).toEqual([true, true, true, true, 'draft']);
});

// And whichever way Python hands back a row a page read, a function's result, a
// container Python filled, a list Python sorted anew, it is that row.
test('a row a page read is the row Python hands back, by any way', () => {
    store.rows = [{ n: 1 }, { n: 2 }];

    const row = store.rows[0];
    const first = store.first();

    store.keep_first();

    const kept = store.kept.first;

    store.resort();

    expect([first === row, kept === row, store.rows[1] === row]).toEqual([true, true, true]);
});

// One object in two places is one dict, as it is one object to JavaScript and
// would be to Python, whoever reads first: a write through either place is seen
// through the other.
test.for([
    ['nothing read first', false],
    ['a page reading a place first', true]
])('one object in two places is one dict, %s', ([, readFirst]) => {
    const source = { n: 1 };

    store.rows = [source, source];
    if (readFirst) expect(store.rows[0].n).toBe(1);

    expect(store.same()).toBe(true);

    store.write_first(6);

    expect([store.second_n(), store.rows[1].n, store.rows[0] === store.rows[1], source.n]).toEqual([6, 6, true, 1]);
});

// And one a function binds to two names, `left = right = record`, is one, as
// Python's one evaluation binds both names to one object, whichever is read
// first, one with a getter too, which the host adopts: made at each name's
// first read, it was two, a write through one name unseen through the other,
// and the page showed the old title beside the new.
test.for([
    ['left', 'plain'],
    ['right', 'plain'],
    ['left', 'with a getter'],
    ['right', 'with a getter']
])('one object a function binds to two names is one, %s read first, %s', ([first, kind]) => {
    const target = document.body.appendChild(document.createElement('div'));
    const record =
        kind === 'plain'
            ? { title: 'Atlas' }
            : {
                  title: 'Atlas',
                  get label() {
                      return this.title.toUpperCase();
                  }
              };

    store.receive(record);
    expect(store[first].title).toBe('Atlas');
    mount(PairReader, { target });
    flushSync();
    store.rename('Atlas revised');
    flushSync();

    expect([store.one_pair(), store.left === store.right, target.textContent.trim()]).toEqual([true, true, 'Atlas revised | Atlas revised']);
    if (kind === 'plain') expect(record.title).toBe('Atlas');
    else expect(store.right.label).toBe('ATLAS REVISED');
    target.remove();
});

// And whatever JavaScript hands in one call is one graph to Python, as pickle
// loads one dump: a book a list holds and a second name holds, given as two
// arguments or as two fields of one object, is one dict. Made at each name's
// first read, the list held a second copy, and a write through the chosen
// book left the row's title as it was.
test.for([['two arguments'], ['one object']])('one object a call hands under two names is one, given as %s', ([how]) => {
    const target = document.body.appendChild(document.createElement('div'));
    const book = { title: 'Atlas' };
    const shelf = [book];

    if (how === 'two arguments') store.choose(shelf, book);
    else store.choose_from({ rows: shelf, selected: book });
    mount(ChosenReader, { target });
    flushSync();
    store.rename('Atlas revised');
    flushSync();

    expect([store.chosen_first(), store.rows[0] === store.left, target.textContent.trim(), book.title]).toEqual([
        true,
        true,
        'Atlas revised | Atlas revised',
        'Atlas'
    ]);
    target.remove();
});

// A load ends with the call it is made in. A coroutine taken up again after
// another call handed an array and a page read it, JavaScript pushing to the
// array in between, reads the array anew: kept past that call, the load gave
// it the list made before the push.
test('a coroutine taken up again reads anew what JavaScript changed since another call', async () => {
    const handed = [{ n: 1 }];
    let ready;
    const pending = store.rows_later(handed, new Promise((resolve) => (ready = resolve)));

    store.choose(handed, handed[0]);

    const before = store.rows.length;

    handed.push({ n: 2 });
    ready();

    expect([before, await pending]).toEqual([1, 2]);
});

// And a write of JavaScript's own is a hand-over of its own, under a Python
// call too: the same array written again, changed, by a callback a Python
// function calls, is read anew, where it was taken for the list that call
// had made of it.
test('a write by a callback a Python function calls is a hand-over of its own', () => {
    const handed = [{ n: 1 }];
    const sizes = [];

    store.run(() => {
        store.rows = handed;
        sizes.push(store.size());
        handed.push({ n: 2 });
        store.rows = handed;
        sizes.push(store.size());
    });

    expect(sizes).toEqual([1, 2]);
});

// And its load lasts the write, to a name that takes none too, a class's: kept,
// a later call handing the same object beside a list holding it made them two,
// the object read in that kept load and the list in the call's.
test('a write to a name that takes no load leaves none behind', () => {
    const book = { title: 'Atlas' };
    const kind = store.Kind;

    try {
        store.Kind = book;
        store.choose([book], book);

        expect([store.chosen_first(), store.rows[0] === store.left]).toEqual([true, true]);
    } finally {
        store.Kind = kind;
    }
});

// What a load is making holds nothing until it is made, the names handed with
// it too: a getter of what was handed reading one of them is refused, where it
// made a second copy of what they shared.
test('a name handed in the load a first read is making is refused while it is made', () => {
    const book = { title: 'Atlas' };
    const shelf = [book];
    let refusal = '';

    Object.defineProperty(shelf, 1, { get: () => store.left, enumerable: true, configurable: true });
    store.choose(shelf, book);
    try {
        store.size();
    } catch (error) {
        refusal = String(error.message);
    }

    expect(refusal).toMatch(/name was read while the store was making/);
});

// But a name whose value its load made already holds it, made whole, while
// another is made: `right` of `left = right = record`, `left` having made the
// record, read by a getter of the list handed beside them. Refused, the list's
// first read failed.
test('a name whose value its load made already is read while another is made', () => {
    const record = { title: 'Atlas' };
    const shelf = [];

    Object.defineProperty(shelf, 0, { get: () => ({ title: store.right.title }), enumerable: true, configurable: true });

    expect([[...store.pair_then_count(record, shelf)], store.left === store.right, store.rows[0].title]).toEqual([['Atlas', 1], true, 'Atlas']);
});

// And one an object holds inside itself is that object, a cycle as it was.
test('an object that holds itself is one object to Python', () => {
    const looped = { n: 1 };

    looped.self = looped;
    store.rows = [looped];

    expect(store.holds_itself()).toBe(true);
});

// And so after a page read it, the object it holds itself through, straight or
// through another: a Python write through the link reaches the page.
test.for([['self'], ['owner']])('an object that holds itself through %s stays one to Python after a page read it', ([link]) => {
    const row = { title: 'Draft' };

    row.self = row;
    row.child = { owner: row };
    store.rows = [row];

    const shown = store.rows[0];
    const seen = [shown.title, store.holds_itself(), store.owned_by_itself()];

    store.publish_through(link);
    seen.push(shown.title, store.rows[0].title, row.title);

    expect(seen).toEqual(['Draft', true, true, 'Published', 'Published', 'Draft']);
});

// What was handed is read at the first read of the name, a change made to it
// before that read there, and is the store's no more: a change after it tells
// nobody, and a write to the store never reaches it.
test("what was handed is read at the store's first read, and never written", () => {
    const meta = { a: 1, b: 1 };

    store.meta = meta;
    meta.a = 2;

    const seen = [store.meta.a];

    meta.b = 3;
    seen.push(store.meta.b);
    store.meta.a = 5;
    delete store.meta.b;
    store.meta.added = 1;
    seen.push(meta.a, meta.b, 'added' in meta, store.meta_size());

    expect(seen).toEqual([2, 1, 2, 3, false, 2]);
});

// The store runs no code of the author's as it takes an array, and a getter
// at an index runs once, at the first read, which makes the list of what it
// reads; a getter not ready yet at the write threw there and the store kept
// the rows it held.
const PLACES = [
    ['the store', false],
    ['an array in it', true]
];

test.for(PLACES)('a getter at an index of %s runs once, at the first read, never at the write', ([, nested]) => {
    let row;
    let runs = 0;
    const sent = Object.defineProperty([undefined, 'b'], 0, {
        get() {
            runs += 1;
            if (row === undefined) throw new Error('not ready yet');
            return row;
        },
        enumerable: true,
        configurable: true
    });
    const shown = () => (nested ? store.rows[0] : store.rows);

    store.rows = nested ? [sent] : sent;

    const seen = [runs];

    row = 42;
    seen.push(shown()[1], shown()[0], runs);
    row = 84;
    seen.push(shown()[0], store.size(), runs);

    expect(seen).toEqual([0, 'b', 42, 1, 42, nested ? 1 : 2, 1]);
});

// A read a getter interrupts makes nothing, by a page or by Python, and the
// next makes the whole: kept, what the conversion had made so far was what the
// next read found, a list short of its last item.
test.for(PLACES)('a read of %s a getter interrupts makes nothing, and the next makes it whole', ([, nested]) => {
    let ready = false;
    const sent = Object.defineProperty(['Atlas'], 1, {
        get() {
            if (!ready) throw new Error('not ready yet');
            return 'Guide';
        },
        enumerable: true,
        configurable: true
    });
    const seen = [];

    store.rows = nested ? [sent] : sent;

    for (const read of [() => store.joined(nested), () => store.rows.length]) {
        try {
            seen.push(read());
        } catch {
            seen.push('interrupted');
        }
    }

    ready = true;
    seen.push(store.joined(nested));
    store.insert_seven(nested);
    seen.push([...(nested ? store.rows[0] : store.rows)]);

    expect(seen).toEqual(['interrupted', 'interrupted', 'Atlas, Guide', ['Atlas', 7, 'Guide']]);
});

// The name holds nothing while the store makes what it was handed Python's: a
// getter of what was handed that reads it then is refused, whoever reads first,
// at any depth, and a getter reading what it is given, `this`, is not. Served
// the value half made, a derived kept what it read there for good; served
// another conversion, the page followed the one the first read then replaced.
test.for([
    ['the store, a page reading first', false, false],
    ['the store, Python reading first', false, true],
    ['an array in it, a page reading first', true, false],
    ['an array in it, Python reading first', true, true]
])('a getter of %s that reads the store as it is made is refused', ([, nested, pythonFirst]) => {
    const shown = () => (nested ? store.rows[0] : store.rows);
    const handed = (heading) =>
        Object.defineProperty(['Section', { title: 'Atlas' }], 0, {
            get: heading,
            enumerable: true,
            configurable: true
        });
    const first = () => (pythonFirst ? store.size() : shown().length);
    let refusal;

    store.rows = nested ? [handed(() => shown()[1].title)] : handed(() => shown()[1].title);

    try {
        first();
    } catch (error) {
        refusal = error.message;
    }

    store.rows = nested ? [handed(function () { return this[1].title; })] : handed(function () { return this[1].title; });

    expect([refusal, shown()[0], first()]).toEqual([expect.stringMatching(/name was read while the store was making/), 'Atlas', pythonFirst && nested ? 1 : 2]);
});

// A question about a name, whether the store holds it, its keys, its deletion,
// makes nothing of what the name holds: asked through the getter,
// `'rows' in store` made the array Python's, and a getter of it that threw
// failed `del rows`.
test('a question about a name makes nothing of what the store holds', () => {
    let runs = 0;
    const sent = Object.defineProperty([1], 0, {
        get() {
            runs += 1;
            throw new Error('not ready yet');
        },
        enumerable: true,
        configurable: true
    });

    store.rows = sent;

    const seen = ['rows' in store, Object.keys(store).includes('rows'), runs];

    store.drop_rows();
    seen.push('rows' in store, runs);
    store.rows = [];

    expect(seen).toEqual([true, true, 0, false, 0]);
});

// What Svelte's state owns, written back to the store, is the same value and
// changes nothing, as with `$state`, a state the store made of an object of
// getters too: kept anew at each write, it was a change each time, a reader
// ran again, and an effect writing it back ran without end.
test("a state of Svelte's written back to the store changes nothing", () => {
    const seen = [];

    for (const handed of [model, { n: 2, get double() { return this.n * 2; } }]) {
        store.meta = handed;
        seen.push(store.meta.count ?? store.meta.double);

        const watcher = watch();

        store.meta = store.meta;

        const echoed = echo();

        seen.push(watcher.runs(), echoed.runs());
        watcher.stop();
        echoed.stop();
    }

    expect(seen).toEqual([1, 1, 1, 4, 1, 1]);
});

// A hole of an array handed is None, as JSON writes one, and as Python's list
// holds no hole.
test('a hole of an array handed is None, as JSON writes one', () => {
    const places = [];

    places[1] = 'b';
    places[3] = 'd';
    store.rows = places;

    expect([store.rows.length, [...store.rows], 0 in store.rows, store.count_none()]).toEqual([4, [undefined, 'b', undefined, 'd'], true, 2]);
});

// An array is the list of its items alone, as JSON and devalue write it, and
// an instance of a class extending Array is kept as itself, as Svelte's state
// makes a proxy of a plain array only.
test('an array is the list of its items alone, and an instance of a class extending Array is itself', () => {
    class Batch extends Array {
        total() {
            return this.reduce((sum, one) => sum + one, 0);
        }
    }

    const tagged = Object.assign([2, 3], { pageTotal: 42 });
    const batch = Batch.from([2, 3]);
    const seen = [];

    store.rows = tagged;
    seen.push(store.rows.pageTotal, [...store.rows], Object.keys(store.rows));
    store.rows = [tagged];
    seen.push(store.rows[0].pageTotal);
    store.rows = batch;
    seen.push(store.rows === batch, store.rows.total());
    store.rows = [batch];
    seen.push(store.rows[0] === batch, store.rows[0].total());

    expect(seen).toEqual([undefined, [2, 3], ['0', '1'], undefined, true, 5, true, 5]);
});

// What else an array held is left out, its getter never run, and a name that
// is no index, written on the list, is refused, as Python refuses an attribute
// on a list.
test.for(PLACES)('what %s held beside its items is left out, and a name that is no index refused', ([, nested]) => {
    const sent = Object.defineProperty([2, 3], 'pageTotal', {
        get() {
            throw new Error('never run');
        },
        enumerable: true
    });
    const shown = () => (nested ? store.rows[0] : store.rows);

    store.rows = nested ? [sent] : sent;

    const seen = [shown().pageTotal, store.kind(nested)];

    expect(() => {
        shown().pageTotal = 42;
    }).toThrow(TypeError);
    store.insert_seven(nested);
    seen.push([...shown()], Object.keys(shown()), 'pageTotal' in shown());

    expect(seen).toEqual([undefined, 'list', [2, 7, 3], ['0', '1', '2'], false]);
});

// An array behind a proxy of JavaScript's is read as the proxy reads it, by
// its `get`: read off the descriptor, its items were the target's.
test.for(PLACES)('an array behind a proxy of %s is read as the proxy reads it', ([, nested]) => {
    const sent = new Proxy([2, 3], { get: (target, key) => (key === '0' ? 22 : key === '1' ? 33 : Reflect.get(target, key)) });
    const shown = () => (nested ? store.rows[0] : store.rows);

    store.rows = nested ? [sent] : sent;

    expect([...shown()]).toEqual([22, 33]);
});

// A sparse array is the list of its places, each hole None, with no place
// asked for its descriptor.
test('a sparse array is the list of its places, its holes None', () => {
    const asked = [];
    const sparse = [];

    sparse[99999] = 'tail';
    store.rows = new Proxy(sparse, {
        getOwnPropertyDescriptor(target, key) {
            asked.push(key);
            return Reflect.getOwnPropertyDescriptor(target, key);
        }
    });

    expect([asked.length < 100, store.rows.length, store.rows[99999], store.rows[0], 0 in store.rows]).toEqual([true, 100000, 'tail', undefined, true]);
});

// An instance of a class extending Array in the store stays itself, whoever
// reads first, as Svelte's state keeps one.
test.for([['a page'], ['Python']])('an instance of a class extending Array in the store stays itself, %s reading first', ([first]) => {
    class Batch extends Array {
        total() {
            return this.reduce((sum, one) => sum + one, 0);
        }
    }

    const batch = Batch.from([2, 3]);

    store.rows = [batch];
    if (first === 'a page') expect(store.rows[0]).toBe(batch);
    store.size();

    expect([store.rows[0] === batch, store.rows[0].total(), store.kind(true)]).not.toContain(false);
});

// An object under a symbol key is the one a page reads after Python reads its
// parent, as one under a name is, and so is one at an index not enumerable.
test('an object under a symbol key stays the one a page reads after Python reads', () => {
    const key = Symbol('settings');

    store.meta = { [key]: { x: 1 }, plain: { y: 2 } };

    const held = store.meta[key];

    store.meta_size();
    held.x = 77;

    expect([store.meta[key] === held, store.meta[key].x]).toEqual([true, 77]);

    const rows = [];

    Object.defineProperty(rows, 0, { value: { x: 1 }, writable: true, enumerable: false, configurable: true });
    store.rows = rows;

    const row = store.rows[0];

    store.size();
    row.x = 77;

    expect([store.rows[0] === row, store.rows[0].x]).toEqual([true, 77]);
});

// A descriptor Svelte's `$state` refuses, the store's views refuse
// (`state_descriptors_fixed`).
test("a getter or a fixed value defined on the store's state is refused, as on $state", () => {
    store.meta = { a: 1 };
    store.rows = [2, 3];

    const defined = (target, descriptor) => {
        try {
            Object.defineProperty(target, 'extra', descriptor);
            return 'defined';
        } catch (error) {
            return error.constructor.name;
        }
    };
    const seen = [
        defined(store.meta, { get: () => 1, enumerable: true, configurable: true }),
        defined(store.rows, { value: { a: 1 }, writable: false, enumerable: true, configurable: true }),
        defined(store.meta, { value: 2, writable: true, enumerable: true, configurable: true })
    ];

    seen.push(store.meta_size(), store.size());

    expect(seen).toEqual(['TypeError', 'TypeError', 'defined', 2, 2]);
});

// A property defined with its value alone is a key of a dict, writable as any,
// a name that is no index refused on a list, and a list's `length` defined as
// it is written.
test('a property defined with its value alone is a key of a dict, and refused on a list', () => {
    store.rows = [2, 3];
    store.meta = { a: 1 };
    Object.defineProperty(store.meta, 'badge', { value: { total: 42 } });

    const seen = [store.meta.badge.total];

    store.meta.badge.total = 84;
    seen.push(store.meta.badge.total);

    try {
        Object.defineProperty(store.rows, 'badge', { value: 1 });
        seen.push('defined');
    } catch (error) {
        seen.push(error.constructor.name);
    }

    Object.defineProperty(store.rows, 'length', { value: 4 });
    seen.push(store.rows.length, store.size());

    expect(seen).toEqual([42, 84, 'TypeError', 4, 4]);
});

// An index not enumerable is an item of the list as any other, a Python list
// holding no such difference.
test.for(PLACES)('an index of %s not enumerable is an item of the list as any other', ([, nested]) => {
    const shown = () => (nested ? store.rows[0] : store.rows);
    const sent = [];

    sent[1] = 'book';
    Object.defineProperty(sent, 2, { value: 'chapter', writable: true, enumerable: false, configurable: true });
    store.rows = nested ? [sent] : sent;

    const visited = [];

    shown().forEach((one) => visited.push(one));

    expect([shown()[2], Object.prototype.propertyIsEnumerable.call(shown(), 2), visited]).toEqual(['chapter', true, [undefined, 'book', 'chapter']]);
});

// An object with a setter is Svelte's state, as a write into Python's data
// makes it: its setter runs on the state, and never writes the object handed.
test('an object with a setter in the store is Svelte state, never writing what was handed', () => {
    const line = { units: 2 };

    store.meta = {
        line,
        get quantity() {
            return this.line.units;
        },
        set quantity(next) {
            this.line.units = next;
        }
    };
    store.meta.quantity = 7;

    expect([store.meta.quantity, store.meta.line.units, line.units]).toEqual([7, 7, 2]);
});

// The same array written again, changed, is read anew, its readers told: kept
// as the value Python made of it, the change never arrived.
test('the same array written again is read anew', () => {
    const target = document.body.appendChild(document.createElement('div'));
    const handed = [{ n: 1 }];

    store.rows = handed;
    mount(KeyedRowsReader, { target });
    flushSync();

    const before = target.querySelectorAll('input').length;

    handed.push({ n: 2 });
    store.rows = handed;
    flushSync();

    expect([before, target.querySelectorAll('input').length, store.size()]).toEqual([1, 2, 2]);
    target.remove();
});
