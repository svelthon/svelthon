import { test, expect } from 'vitest';
import { mount, flushSync } from './mounted.js';
import KeyedRowsReader from './fixtures/KeyedRowsReader.svelte';
import BesideTotal from './fixtures/BesideTotal.svelte';
import { store } from './fixtures/shared_rows.svelte.py';

// Python's first read of what JavaScript handed a store changes nothing a page
// holds: the array and each row stay the objects the page read, as Svelte's
// proxies stay, so a field keyed by its row keeps its node and what was typed
// in it when the list is written again. The getter handed the view of Python's
// list after a mere `len(rows)`, and the field was made anew, empty.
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
// container Python filled, a list Python sorted anew, it is that row, as
// Svelte's proxy is wherever it went. Handed as the view of what Python made of
// it, it was another object.
test('a row a page read is the row Python hands back, by any way', () => {
    store.rows = [{ n: 1 }, { n: 2 }];

    const row = store.rows[0];
    const first = store.first();

    store.keep_first();

    const kept = store.kept.first;

    store.resort();

    expect([first === row, kept === row, store.rows[1] === row]).toEqual([true, true, true]);
});

// One object in two places is two copies, as Svelte's state makes two, whoever
// reads first: what a Python write does no longer hangs on what a page showed.
// Python's conversion shared the object it met twice, where a page's read of a
// place had made it a copy of its own.
test.for([
    ['nothing read first', false],
    ['a page reading a place first', true]
])('one object in two places is two copies, %s', ([, readFirst]) => {
    const source = { n: 1 };

    store.rows = [source, source];
    if (readFirst) expect(store.rows[0].n).toBe(1);

    expect(store.same()).toBe(false);

    store.write_first(6);

    expect([store.second_n(), store.rows[1].n, store.rows[0].n, source.n]).toEqual([1, 1, 6, 1]);
});

// And one an object holds inside itself is that object, a cycle as it was:
// copies of it would never end.
test('an object that holds itself is one object to Python', () => {
    const looped = { n: 1 };

    looped.self = looped;
    store.rows = [looped];

    expect(store.holds_itself()).toBe(true);
});

// And so after a page read it, the object it holds itself through, straight
// or through another, met as JavaScript handed it: read first, the row was a
// node of the store's, and the walk met that object as another, a Python
// write through the link reaching no page.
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

// A hole of an array handed stays a hole, as in the array and in Svelte's
// state: the copy wrote every index, and `forEach` and `in` found an
// `undefined` there.
test('a hole of an array handed stays a hole', () => {
    const places = [];

    places[1] = 'b';
    places[3] = 'd';
    store.rows = places;

    const visited = [];

    store.rows.forEach((one, at) => visited.push(at));

    expect([store.rows.length, visited, 0 in store.rows]).toEqual([4, [1, 3], false]);
});

// An array handed keeps what it holds besides its items, and an instance of a
// class extending Array is kept as itself, as Svelte's state makes a proxy of
// a plain array only: the copy was a bare array of the items, the property and
// the class's methods gone.
test('an array keeps its properties, and an instance of a class extending Array is itself', () => {
    class Batch extends Array {
        total() {
            return this.reduce((sum, one) => sum + one, 0);
        }
    }

    const tagged = Object.assign([2, 3], { pageTotal: 42 });
    const batch = Batch.from([2, 3]);
    const seen = [];

    store.rows = tagged;
    seen.push(store.rows.pageTotal, [...store.rows]);
    store.rows = [tagged];
    seen.push(store.rows[0].pageTotal);
    store.rows = batch;
    seen.push(store.rows === batch, store.rows.total());
    store.rows = [batch];
    seen.push(store.rows[0] === batch, store.rows[0].total());

    expect(seen).toEqual([42, [2, 3], 42, true, 5, true, 5]);
});

// A getter an array holds runs at each read, as Svelte's proxy reads it, and
// never as the store takes the array: run there, a getter not ready yet threw
// at the write, the store keeping the rows it held, and its first answer
// stayed for good.
test('a getter an array holds runs at each read, never as the store takes it', () => {
    let total;
    const paged = () =>
        Object.defineProperty([2, 3], 'pageTotal', {
            get() {
                if (total === undefined) throw new Error('not counted yet');
                return total;
            },
            enumerable: true,
            configurable: true
        });
    const seen = [];

    store.rows = paged();
    seen.push([...store.rows]);
    total = 42;
    seen.push(store.rows.pageTotal);
    total = 84;
    seen.push(store.rows.pageTotal);
    total = undefined;
    store.rows = [paged()];
    seen.push(store.rows[0].length);
    total = 42;
    seen.push(store.rows[0].pageTotal);
    total = 84;
    seen.push(store.rows[0].pageTotal);

    expect(seen).toEqual([[2, 3], 42, 84, 2, 42, 84]);
});

// And Python's read, which makes it Python's list, keeps what else it holds:
// the list holds the items, the array the rest, whoever reads first, an array
// in an array too. The view of the list stood for all of it, and `pageTotal`
// was gone after a `len(rows)`.
test.for([
    ['a page reading first', true],
    ['Python reading first', false]
])('an array keeps its properties after Python reads it, %s', ([, pageFirst]) => {
    const tagged = () => Object.assign([2, 3], { pageTotal: 42 });
    const read = (rows) => [rows.pageTotal, Object.keys(rows), Object.hasOwn(rows, 'pageTotal'), [...rows]];
    const seen = [];

    store.rows = tagged();
    if (pageFirst) seen.push(store.rows.pageTotal);
    seen.push(store.size(), ...read(store.rows));
    store.rows.note = 'kept';
    seen.push(store.rows.note);
    store.rows = [tagged()];
    if (pageFirst) seen.push(store.rows[0].pageTotal);
    seen.push(store.size(), ...read(store.rows[0]));

    expect(seen).toEqual([
        ...(pageFirst ? [42] : []),
        2,
        ...[42, ['0', '1', 'pageTotal'], true, [2, 3]],
        'kept',
        ...(pageFirst ? [42] : []),
        1,
        ...[42, ['0', '1', 'pageTotal'], true, [2, 3]]
    ]);
});

// What else an array holds stays JavaScript's beside the list Python makes of
// its items, whoever reads first, at any depth: a getter runs on the list,
// and JavaScript writes there. Made Svelte's state for its getter, the array
// was no list to Python, and a page that had read it failed at Python's first
// read; read first by Python, it was the bare view of the list, which refused
// a property.
const ORDERS = [
    ['the store', 'a page', false],
    ['the store', 'Python', false],
    ['an array in it', 'a page', true],
    ['an array in it', 'Python', true]
];

test.for(ORDERS)('a getter of %s stays beside the list Python makes, %s reading first', ([, first, nested]) => {
    // Not configurable, as `defineProperty` leaves it: the copy's own is, or
    // the view of the list, which holds none, reported another.
    const sent = Object.defineProperty([2, 3], 'pageTotal', {
        get() {
            return 10 * this.length + this[0];
        },
        enumerable: true
    });
    const shown = () => (nested ? store.rows[0] : store.rows);

    store.rows = nested ? [sent] : sent;
    if (first === 'a page') expect(shown().pageTotal).toBe(22);

    const seen = [store.size(), store.kind(nested), shown().pageTotal];

    store.insert_seven(nested);
    seen.push([...shown()], shown().pageTotal, Object.keys(shown()));

    expect(seen).toEqual([nested ? 1 : 2, 'list', 22, [2, 7, 3], 32, ['0', '1', '2', 'pageTotal']]);
});

test.for(ORDERS)('JavaScript writes beside the list Python makes of %s, %s reading first', ([, first, nested]) => {
    const shown = () => (nested ? store.rows[0] : store.rows);

    store.rows = nested ? [[2, 3]] : [2, 3];
    if (first === 'a page') expect(shown().length).toBe(2);
    store.size();
    shown().pageTotal = 42;
    store.insert_seven(nested);

    expect([shown().pageTotal, [...shown()], Object.keys(shown())]).toEqual([42, [2, 7, 3], ['0', '1', '2', 'pageTotal']]);
});

// The store runs no code of the author's as it takes an array, at an index as
// at a name, and the proxy runs an accessor on itself, as Svelte's proxy calls
// a setter on its receiver: an index's getter ran at a copy, threw at the write
// and kept its first answer for good; a setter ran on the copy, and reached
// through it the row JavaScript had handed, which it wrote.
const PLACES = [
    ['the store', false],
    ['an array in it', true]
];

test.for(PLACES)('a getter at an index of %s runs at each read, never as the store takes it', ([, nested]) => {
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

    const seen = [shown()[1], runs];

    row = 42;
    seen.push(shown()[0]);
    row = 84;
    seen.push(shown()[0], runs);

    // And once by Python's first read, which makes the list of what it
    // reads: the walk after it ran the getter again, and one refusing its
    // next read made `len()` fail.
    store.size();
    seen.push(runs);

    expect(seen).toEqual(['b', 0, 42, 84, 2, 3]);
});

// An array behind a proxy of JavaScript's is read as Svelte's proxy reads it,
// by its `get`, a getter by its descriptor still kept: read off the
// descriptor, its items were the target's, not what the proxy hands.
test.for(PLACES)('an array behind a proxy of %s is read as the proxy reads it', ([, nested]) => {
    const sent = new Proxy([2, 3], { get: (target, key) => (key === '0' ? 22 : key === '1' ? 33 : Reflect.get(target, key)) });
    const shown = () => (nested ? store.rows[0] : store.rows);

    store.rows = nested ? [sent] : sent;

    expect([...shown()]).toEqual([22, 33]);
});

// A sparse array taken with no walk of its places: asked at every place, two
// million holes cost a third of a second at each write.
test('a sparse array is taken without asking every place', () => {
    const asked = [];
    const sparse = [];

    sparse[99999] = 'tail';
    store.rows = new Proxy(sparse, {
        getOwnPropertyDescriptor(target, key) {
            asked.push(key);
            return Reflect.getOwnPropertyDescriptor(target, key);
        }
    });

    expect([asked.length < 100, store.rows.length, store.rows[99999], 0 in store.rows]).toEqual([true, 100000, 'tail', false]);
});

// What an array holds beside its items stays the store's after Python reads
// it, as the face a page reads it by, whoever reads first, at any depth: the
// view of the list handed the store's node of it instead, another object, or,
// not read yet, the object JavaScript had handed, which a write then changed.
test.for(ORDERS)('an object beside the items of %s stays the one a page reads, %s reading first', ([, first, nested]) => {
    const sent = Object.assign([2, 3], { meta: { count: 10 } });
    const original = sent.meta;
    const shown = () => (nested ? store.rows[0] : store.rows);

    store.rows = nested ? [sent] : sent;

    const held = first === 'a page' ? shown().meta : undefined;

    store.size();

    const meta = shown().meta;

    meta.count = 11;

    expect([held === undefined || held === meta, meta === shown().meta, shown().meta.count, original.count]).toEqual([true, true, 11, 10]);
});

// An instance of a class extending Array in the store stays itself after
// Python reads, whoever reads first, as Svelte's state keeps one: made a list
// by Python's read, a page read another object, its methods gone.
test.for(ORDERS.filter(([, , nested]) => nested))('an instance of a class extending Array in %s stays itself, %s reading first', ([, first]) => {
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

// An array or a plain object JavaScript writes beside the items once Python
// has made the list is the store's, as Svelte makes what is written into its
// state: kept as it was handed, a write to it changed the object JavaScript
// had, and a page showing it stayed as it was.
test.for(PLACES)('an object written beside the items of %s after Python reads is the store own', ([, nested]) => {
    const target = document.body.appendChild(document.createElement('div'));
    const shown = () => (nested ? store.rows[0] : store.rows);
    const info = { total: 42 };

    store.rows = nested ? [[2, 3]] : [2, 3];
    store.size();
    mount(BesideTotal, { target, props: { nested } });
    shown().pageInfo = info;
    flushSync();

    const seen = [target.textContent];

    shown().pageInfo.total = 84;
    flushSync();
    seen.push(target.textContent, info.total);
    target.remove();

    expect(seen).toEqual(['42', '84', 42]);
});

// An object under a symbol key stays the one a page reads after Python reads
// its parent, as one under a name does: the walk after Python's read read the
// names alone, and the object under the symbol was another to the page, a
// write to the one it held told nobody.
test('an object under a symbol key stays the one a page reads after Python reads', () => {
    const key = Symbol('settings');

    store.meta = { [key]: { x: 1 }, plain: { y: 2 } };

    const held = store.meta[key];

    store.meta_size();
    held.x = 77;

    expect([store.meta[key] === held, store.meta[key].x]).toEqual([true, 77]);

    // And one at an index not enumerable, which Python's list holds as any
    // item: walked by the enumerable ones alone, it was another to the page.
    const rows = [];

    Object.defineProperty(rows, 0, { value: { x: 1 }, writable: true, enumerable: false, configurable: true });
    store.rows = rows;

    const row = store.rows[0];

    store.size();
    row.x = 77;

    expect([store.rows[0] === row, store.rows[0].x]).toEqual([true, 77]);
});

// A descriptor Svelte's `$state` refuses, the store's state refuses
// (`state_descriptors_fixed`): a getter defined on a store's object made it
// Svelte's state at Python's read, which then failed, and a value not
// writable failed the read that kept it.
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

// A property defined with its value alone is the state's as Svelte's makes
// it, writable and configurable: defined with the flags it left out false,
// its object could not be made the store's at its first read, which threw.
test('a property defined on the store state with its value alone is read and written', () => {
    store.rows = [2, 3];
    store.meta = { a: 1 };
    Object.defineProperty(store.rows, 'badge', { value: { total: 42 } });
    Object.defineProperty(store.meta, 'badge', { value: { total: 42 } });

    const seen = [store.rows.badge.total, store.meta.badge.total];

    store.rows.badge.total = 84;
    store.meta.badge.total = 84;
    seen.push(store.rows.badge.total, store.meta.badge.total);

    // And one that exists keeps its own flags, an array's `length` not
    // configurable, before Python's read and after it: made configurable, or
    // handed not enumerable to the view, it was refused.
    Object.defineProperty(store.rows, 'length', { value: 4 });
    seen.push(store.rows.length);
    store.size();
    Object.defineProperty(store.rows, 'length', { value: 5 });
    seen.push(store.rows.length);

    expect(seen).toEqual([42, 42, 84, 84, 4, 5]);
});

// The store reads every own property of what it was handed, as Svelte's proxy
// reads every one its target holds: copied, an index not enumerable was
// dropped from a sparse array and made enumerable in a dense one.
test.for(PLACES)('an index of %s not enumerable stays one in the store', ([, nested]) => {
    const shown = () => (nested ? store.rows[0] : store.rows);
    const seen = [];

    for (const length of [12, 3]) {
        const sent = [];

        sent[1] = 'book';
        sent.length = length;
        Object.defineProperty(sent, 2, { value: 'chapter', writable: true, enumerable: false, configurable: true });
        store.rows = nested ? [sent] : sent;

        const visited = [];

        shown().forEach((one) => visited.push(one));
        seen.push([shown()[2], 2 in shown(), Object.prototype.propertyIsEnumerable.call(shown(), 2), visited]);
    }

    expect(seen).toEqual([
        ['chapter', true, false, ['book', 'chapter']],
        ['chapter', true, false, ['book', 'chapter']]
    ]);
});

// The store's state is Svelte's proxy of what it was handed, as `$state` is:
// what was handed never written, each place read at its first read, and what
// Svelte's proxy leaves unwritten left so. Copied at the write, a place read
// after a write to what was handed held the old value, a getter alone or a name
// of the prototype was written on the copy, an item written came before a name,
// and the copy's prototype could be set.
test("the store's state reads and writes what it was handed as Svelte's proxy does", () => {
    const meta = { a: 1, b: 1 };

    store.meta = meta;

    const seen = [store.meta.a];

    meta.a = 2;
    meta.b = 2;
    seen.push(store.meta.a, store.meta.b);
    store.meta.a = 5;
    delete store.meta.b;
    store.meta.added = 1;
    seen.push(meta.a, meta.b, 'added' in meta);

    store.rows = Object.defineProperty([1, 2], 'total', { get: () => 1, enumerable: true, configurable: true });
    store.rows.total = 5;
    store.rows.toString = () => 'mine';
    store.rows.tag = 'x';
    store.rows.push(3);
    seen.push(store.rows.total, Object.hasOwn(store.rows, 'toString'), Object.keys(store.rows));

    try {
        Object.setPrototypeOf(store.rows, null);
        seen.push('set');
    } catch (error) {
        seen.push(error.constructor.name);
    }

    seen.push(store.size());

    // And a property's descriptor hands what a read hands: handed what the
    // store held beneath the proxy, a write there told no page.
    store.rows = [{ title: 'Draft' }];
    store.meta = { featured: { title: 'Draft' } };

    const row = store.rows[0];
    const featured = store.meta.featured;

    seen.push(Object.getOwnPropertyDescriptor(store.rows, '0').value === row, Object.getOwnPropertyDescriptor(store.meta, 'featured').value === featured);

    // Its keys listed with none of its values read, as Svelte's proxy lists
    // them: read, a getter of what was handed ran, and the value it found
    // stayed, a later change of what was handed never seen.
    const sent = { title: 'Draft' };
    let ready = false;

    store.meta = new Proxy(sent, {
        get(target, key) {
            if (key === 'title' && !ready) throw new Error('not ready yet');
            return Reflect.get(target, key);
        }
    });

    const listed = Object.keys(store.meta);

    sent.title = 'Published';
    ready = true;
    seen.push(listed, store.meta.title);

    // A getter beside the items runs on the proxy, before Python's read as
    // after it: run on the view of Python's list, `this` was another object.
    const headings = new WeakMap();

    store.rows = Object.defineProperty(['Atlas'], 'heading', {
        get() {
            return headings.get(this) ?? 'Missing';
        },
        enumerable: true,
        configurable: true
    });
    headings.set(store.rows, 'Latest arrivals');
    seen.push(store.rows.heading);
    store.size();
    seen.push(store.rows.heading);

    expect(seen).toEqual([1, 1, 2, 2, 2, false, 1, false, ['0', '1', 'total', 'tag', '2'], 'TypeError', 3, true, true, ['title'], 'Published', 'Latest arrivals', 'Latest arrivals']);
});

test.for(PLACES)('a setter of %s writes what the store holds, never the row it was handed', ([, nested]) => {
    const line = { units: 2 };
    const sent = Object.defineProperty([line], 'quantity', {
        get() {
            return this[0].units;
        },
        set(next) {
            this[0].units = next;
        },
        enumerable: true,
        configurable: true
    });
    const shown = () => (nested ? store.rows[0] : store.rows);

    store.rows = nested ? [sent] : sent;
    shown().quantity = 7;

    expect([shown().quantity, shown()[0].units, line.units]).toEqual([7, 7, 2]);
});

// A Python read interrupted leaves nothing made, and the next one makes the
// whole: kept, what the walk had made so far was what the next read found, a
// list short of its last item, or one never filled; and interrupted past the
// walk, the list the next read found was never handed to the page, which read
// on what JavaScript had handed and no Python write.
test.for(PLACES)('a Python read of %s interrupted leaves the next one whole', ([, nested]) => {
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

    try {
        seen.push(store.joined(nested));
    } catch {
        seen.push('interrupted');
    }

    ready = true;
    seen.push(store.joined(nested));

    let listing = false;
    const listed = new Proxy(['Atlas', 'Guide'], {
        ownKeys(target) {
            if (!listing) throw new Error('not listed yet');
            return Reflect.ownKeys(target);
        }
    });

    store.rows = [listed];

    try {
        seen.push(store.joined(true));
    } catch {
        seen.push('interrupted');
    }

    listing = true;
    seen.push(store.joined(true));
    store.insert_seven(true);
    seen.push([...store.rows[0]]);

    expect(seen).toEqual(['interrupted', 'Atlas, Guide', 'interrupted', 'Atlas, Guide', ['Atlas', 7, 'Guide']]);
});
