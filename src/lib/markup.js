// The markup half of the preprocessor: turning a Svelte template's expressions
// into Python. Pure string work, and deliberately free of any Node import: the
// browser playground compiles components client-side and needs exactly this,
// while the file next door needs `fs` and `path` and cannot be loaded there.
import { parse } from 'svelte/compiler';
import { attributeWrapper, textAttribute, truthBinding, BOOLEAN_ATTRIBUTES, BOOLEAN_PROPERTIES } from './attributes.js';
import { CALLS } from './template-names.js';
import {
    atomic,
    replaceLiterals,
    NAME_CHAR,
    NAME,
    CONVERSION,
    pythonName,
    sameName,
    targetTree,
    symbolTable,
    freeNames,
    callsAnything,
    handedLate,
    computing as computingIn,
    costly as costlyIn,
    JS_RESERVED,
    COMPILER_PREFIX
} from 'brycomp';

// The scanners below look for a closing character and have to know which
// characters are not code, and `atomic` says: the brace, the bracket, the
// top-level walk, the walrus rewrite and the key of an `{#each}`. `tagValue` is
// not one of them; it reads markup, where these rules do not hold.

// Find the '}' closing the block that opens at `start`, ignoring braces inside
// string literals and comments.
//
// **The bound of every walk in this file is unfalsifiable, and it is worth
// saying once here rather than six times.** A mutation sweep turns `i < length`
// into `i <= length` at six of them and none can be told apart: the extra pass
// reads `source[i]` as `undefined`, every comparison against it is false, and
// the walk ends where it would have ended. What *is* separable is what a walk
// hands back, and that is what `tests/quote-state.test.js` and the scanner rows
// of `tests/markup.test.js` read.
function closingBrace(source, start) {
    let depth = 0;

    for (let i = start; i < source.length; i++) {
        // Svelte's own sigils open a block: `{#each`, `{:else`, `{/if`, `{@html`.
        // The `#` of a block is not the `#` of a Python comment, and only the
        // opening brace of *this* block can carry one: a `{` further in belongs
        // to a dict literal, where `#` means what Python says it means.
        if (i === start && '#:/@'.includes(source[start + 1])) {
            depth++;
            i++;
            continue;
        }

        const skip = atomic(source, i);

        if (skip > 0) {
            i += skip - 1;
            continue;
        }

        const c = source[i];

        if (c === '{') depth++;
        else if (c === '}' && --depth === 0) return i;
    }

    return -1;
}

// The bracket closing the one that opens at `start`, whichever it is, ignoring
// brackets inside string literals. `(` for a group or a call, `[` for the
// subscript a walrus may aim at, `{` for the object pattern a snippet
// parameter may destructure.
const CLOSES = { '(': ')', '[': ']', '{': '}' };

function closingPair(source, start) {
    const open = source[start];
    const close = CLOSES[open];
    let depth = 0;

    for (let i = start; i < source.length; i++) {
        const skip = atomic(source, i);

        if (skip > 0) {
            i += skip - 1;
            continue;
        }

        const c = source[i];

        if (c === open) depth++;
        else if (c === close && --depth === 0) return i;
    }

    return -1;
}

// `text` without the groups that hold all of it: `((rows))` is `rows`, and
// `(a), (b)` stays as it is.
function ungrouped(text) {
    let inside = text.trim();

    while (inside.startsWith('(') && closingPair(inside, 0) === inside.length - 1) inside = inside.slice(1, -1).trim();

    return inside;
}

// Walk `text` at depth zero, ignoring anything inside a string, a bracket or a
// parenthesis. Used to find where an expression ends (a comma between two
// arguments, or the `then` of an await block) without parsing Python.
function atTopLevel(text, visit) {
    let depth = 0;

    for (let i = 0; i < text.length; i++) {
        const skip = atomic(text, i);

        if (skip > 0) {
            i += skip - 1;
            continue;
        }

        const c = text[i];

        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        else if (depth === 0 && visit(i) === true) return i;
    }

    return -1;
}

// The call a `{@render}` makes, `callee(arguments)`: the last group at top
// level, when it closes the expression. The first parenthesis is not it:
// `(first)(1.0)` groups its callee, and `pick(a, b)(1.0)` calls a factory
// first. A group holding the whole call groups it and no more, as Svelte reads
// `{@render (row(1.0))}`, whose arguments are Python's all the same. Null for
// anything else, which Svelte refuses in its own words.
function renderedCall(written) {
    const text = ungrouped(written);
    let depth = 0;
    let last = -1;

    for (let i = 0; i < text.length; i++) {
        const skip = atomic(text, i);

        if (skip > 0) {
            i += skip - 1;
            continue;
        }

        const c = text[i];

        if (c === '(' && depth === 0) last = i;
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
    }

    return last > 0 && closingPair(text, last) === text.length - 1
        ? { head: text.slice(0, last), args: text.slice(last + 1, -1) }
        : null;
}

// `f(a, b)` → ['a', 'b'], with a comma inside a literal or a call left alone,
// and the two that Python writes inside an element at its top level: a
// lambda's parameters, up to its colon, and the target of a generator's `for`,
// up to its `in`. `item(lambda x, y: x + y)` passes one callback, and
// `sum(x for x, y in pairs)` one generator.
function arguments_(text) {
    const parts = [];
    const awaited = [];
    let from = 0;

    atTopLevel(text, (i) => {
        KEYWORD_AT.lastIndex = i;
        const keyword = KEYWORD_AT.exec(text)?.[1];

        if (keyword === 'lambda') awaited.push(':');
        else if (keyword === 'for') awaited.push('in');
        else if (keyword === 'in' && awaited.at(-1) === 'in') awaited.pop();
        else if (text[i] === ':' && text[i + 1] !== '=' && awaited.at(-1) === ':') awaited.pop();
        else if (text[i] === ',' && awaited.length === 0) {
            parts.push(text.slice(from, i));
            from = i + 1;
        }
        return false;
    });

    const last = text.slice(from);
    if (last.trim() || parts.length) parts.push(last);

    return parts;
}

// A word that cannot be called, sitting where a callee would be. Python allows a
// space between a callee and its parenthesis, so `f (x)` is a call and `not (x)`
// is not, and the only thing that tells them apart is whether the word is a
// keyword. Only the ones that can be followed by a parenthesised expression are
// listed; `def` or `class` cannot appear inside a template expression at all.
// The keywords themselves, and the boundary in front of one is the same class as
// the rest of a name, not `\w`, which is ASCII. `énot` is a perfectly good
// Python name ending in four letters that spell a keyword: with an ASCII
// boundary, `é` would end the word before it and `énot(x := 1)` would read as a
// grouping. The class is a constant, and the three readers share it.
const KEYWORD_BEFORE = new RegExp(
    `(^|[^${NAME_CHAR}.])(not|and|or|if|else|in|is|return|yield|lambda|await|assert|` +
        `del|elif|while|for|from|import|raise|with|as|None|True|False)$`,
    'u'
);

// The keywords that hold a comma until their own end, starting at `lastIndex`
// and spelled whole, with the same boundary: `x.lambda` and `info` are none.
const KEYWORD_AT = new RegExp(`(?<![${NAME_CHAR}.])(lambda|for|in)(?![${NAME_CHAR}])`, 'uy');

// What a callable can end with, just before the parenthesis of a call: the last
// character of a name by the same classes as `NAME`, or the close of a
// subscript, a group or a string.
const NAME_END = new RegExp(`[${NAME_CHAR})\\]"']$`, 'u');

// Whether an expression is a call at its top, which is what Svelte asks of a
// handler before warning that it gave no function (`has_side_effects`):
// `onclick={save()}` gave none by mistake, and a name holding None gives none
// on purpose, as an optional handler. A call at the top is the expression's
// last group, after something a callable ends with, with nothing at the top
// level binding looser: no operator, keyword or comma. A walrus is an
// assignment, which Svelte counts as one too.
const LOOSER = new RegExp(
    `[-+*/%@<>=!|&^~,:]|(?<![${NAME_CHAR}])(?:lambda|if|else|or|and|not|in|is|await|yield|for)(?![${NAME_CHAR}])`,
    'u'
);

function calledAtTop(expression) {
    const text = ungrouped(expression);

    let top = '';
    let last = -1;
    let depth = 0;

    for (let i = 0; i < text.length; i++) {
        const skip = atomic(text, i);

        if (skip > 0) {
            i += skip - 1;
            continue;
        }

        const c = text[i];

        if (c === '(' && depth === 0) last = i;
        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') depth--;
        else if (depth === 0) top += c;
    }

    if (top.includes(':=')) return true;
    if (LOOSER.test(top) || last <= 0 || closingPair(text, last) !== text.length - 1) return false;

    return NAME_END.test(text.slice(0, last).trimEnd());
}

// Whether Svelte reads a prop written as this expression again at each read
// of the child, as it reads a name or a member, rather than holding it in a
// derived of its own (`should_wrap_in_derived`): Python's name, attribute or
// subscript at the top.
function readByMember(expression) {
    const tree = targetTree(`(${expression}\n)`);
    const ast = globalThis.__BRYTHON__.ast;

    return tree instanceof ast.Name || tree instanceof ast.Attribute || tree instanceof ast.Subscript;
}

// Whether an expression is a function written in place, `lambda event: …`,
// which Svelte hands as the handler itself (`build_event_handler`).
function writesFunction(expression) {
    return targetTree(`(${expression}\n)`) instanceof globalThis.__BRYTHON__.ast.Lambda;
}

const WALRUS_NAME = new RegExp(`^\\s*(${NAME})`, 'u');
const WALRUS_ARROW = /^\s*:=\s*/;

// What is written between a key's brackets, as one argument of a call: a
// slice as Python spells it as an expression, `slice(start, stop, step)`, a
// bound left out being `None`, so that `items[0:1] := [9]` writes what
// `items[0:1] = [9]` writes; left to Python, the walrus was refused as CPython
// refuses one on a subscript, where every other key was written. Null for a
// part with three colons.
//
// The slice is the engine's, under the compiler's name (`__brycomp_slice`): a `slice`
// of the author's, a function or a number, was called in its place.
//
// **Each `lambda` takes the next colon**, as Python reads one: its body is an
// expression, which holds none, so `lambda: 1 : 2` is a slice from a lambda
// and `1 if True else lambda: 2` is no slice at all. Told by where the part
// starts, a lambda after its first word cut a slice through its own colon,
// and one that opened the part hid the slice after it.
const LAMBDA = /^lambda(?!\p{XID_Continue})/u;
const NAME_BEFORE = /\p{XID_Continue}$/u;

// A generator's clause, its `for` a whole word as Python reads one: told by an
// ASCII word boundary, `forêt` and `força` began a clause, and the walrus they
// were the value of came apart.
const FOR_CLAUSE = /^(?:async\s+)?for(?!\p{XID_Continue})/u;

function slices(inner) {
    const parts = arguments_(inner);
    const colons = (part) => {
        const at = [];
        let lambdas = 0;

        atTopLevel(part, (i) => {
            if (LAMBDA.test(part.slice(i)) && !NAME_BEFORE.test(part.slice(0, i))) lambdas++;
            else if (part[i] !== ':' || part[i + 1] === '=') return false;
            else if (lambdas > 0) lambdas--;
            else at.push(i);
            return false;
        });
        return at;
    };

    if (!parts.some((part) => colons(part).length > 0)) return inner;

    const written = parts.map((part) => {
        const at = colons(part);

        if (at.length === 0) return part.trim();
        if (at.length > 2) return null;

        const cuts = [-1, ...at, part.length];
        const bounds = cuts.slice(1).map((end, n) => part.slice(cuts[n] + 1, end).trim() || 'None');

        return `${CALLS.slice}(${bounds.join(', ')})`;
    });

    return written.includes(null) ? null : written.join(', ');
}

// What a walrus aims at, which is more than Python's own grammar allows it.
//
// PEP 572 restricts the target to a single name; JavaScript's `=` takes a name,
// an attribute and a key alike, and every handler upstream writes one of the
// three. Svelthon's dot already finds a key rather than only an attribute, both
// reading a template expression and writing through `bind:`. The walrus was the
// one place that decision had not been carried, which is why `spring.target`
// needed `setattr` while nothing else did.
//
// Returns the name for the plain form, or the object and key for the other two,
// with `subscript` telling which was written. Null when there is no walrus here.
//
// The object may start in parentheses, `(left if ready else right).label`, or
// be a list, a dict or a set written there, `[left, right][i].label`, as
// Python's `=` writes through each: told by a name at the start, the walrus was
// left to Python, which refused the build.
function walrusTarget(text) {
    const found = text.match(WALRUS_NAME);
    const blank = text.match(/^[ \t\f\r\n]*/)[0].length;
    const grouped = found || !(text[blank] in CLOSES) ? -1 : closingPair(text, blank);

    if (!found && grouped === -1) return null;

    let index = found ? found[0].length : grouped + 1;
    let object = null;
    let key = null;
    let subscript = false;
    // A call is a step of the object, `make(1).x := 1` as `box.n := 1`, and no
    // target of its own: Python refuses `f() := 1` in its words.
    let called = false;

    // The *last* step is the one being assigned; everything before it is the
    // object to assign into. `a.b.c := 1` writes `c` on `a.b`. Python lets
    // blanks stand before each step, `items [0]` and `model .value` being
    // `items[0]` and `model.value`.
    while (index < text.length) {
        index += text.slice(index).match(/^[ \t\f\r\n]*/)[0].length;

        if (text[index] === '.') {
            const attribute = text.slice(index + 1).match(WALRUS_NAME);
            if (!attribute) return null;

            object = text.slice(0, index).trim();
            // A name as Python reads it, `box.ﬁeld` being `box.field`.
            key = `"${pythonName(attribute[1])}"`;
            subscript = false;
            index += 1 + attribute[0].length;
        } else if (text[index] === '[') {
            const close = closingPair(text, index);
            if (close === -1) return null;

            const inner = text.slice(index + 1, close).trim();
            const sliced = slices(inner);

            // Three colons, which no slice holds: Python says so in its words.
            if (sliced === null) return null;

            object = text.slice(0, index).trim();
            // The key is one argument of the call it goes into. Python reads a
            // comma or a star between the brackets as a tuple, `grid[1, 2]`
            // being `grid[(1, 2)]` and `grid[*keys]` being `grid[(*keys,)]`;
            // passed bare, `1, 2` was two arguments and wrote `2` under `1`.
            const comma = atTopLevel(inner, (i) => inner[i] === ',') !== -1;
            // And a `:=` alone between the brackets, `items[i := 0]`, which
            // Python reads as the key `i := 0` binds: the key written in the
            // parentheses it then stands in, as `items[(i := 0)]` writes it,
            // the component's `i` with it. Cut at its colon, it was a slice.
            const named = !comma && atTopLevel(inner, (i) => inner[i] === ':' && inner[i + 1] === '=') !== -1;

            key = comma || inner.startsWith('*') ? `(${sliced}${comma ? '' : ','})` : named ? `(${sliced})` : sliced;
            subscript = true;
            index = close + 1;
            called = false;
            continue;
        } else if (text[index] === '(') {
            const close = closingPair(text, index);
            if (close === -1) return null;

            index = close + 1;
            called = true;
            continue;
        } else break;

        called = false;
    }

    const arrow = text.slice(index).match(WALRUS_ARROW);
    if (!arrow || called || (object === null && !found)) return null;

    return {
        name: object === null ? found[1] : null,
        object,
        key,
        subscript,
        length: index + arrow[0].length
    };
}

// `(name := value)` is the one assignment Python allows inside an expression,
// and therefore the only one a `lambda` can hold, which is exactly what a
// handler needs, since `onclick={() => (open = !open)}` has no Python twin.
//
// Its own meaning is useless here: PEP 572 binds in the enclosing *function*,
// and a lambda is one, so the write dies with the call, silently, which is
// worse than an error. A template is not plain Python either; it already has
// `{#if}`, `{:else}` and four implicit wrappers. So here the walrus writes the
// component's name, through the namespace and therefore through the signal.
//
// Only the parenthesised form, which is the one Python's own grammar forces in
// a lambda. `f(x := 1)` keeps its meaning: a temporary the call consumes.
// The text of a group with its comments and its line continuations made
// blanks of the same length, its strings kept: what Python reads between
// tokens, written out. Left in, a comment between a name and its `:=` hid the
// walrus, which Python then refused, and one after the value took the
// parenthesis the rewrite closed with, `__brycomp_assign("count", 7 # note)`.
function uncommented(text) {
    let out = '';

    for (let i = 0; i < text.length; i++) {
        const skip = atomic(text, i);

        if (skip > 0) {
            out += text[i] === '#' ? ' '.repeat(skip) : text.slice(i, i + skip);
            i += skip - 1;
        } else if (text[i] === '\\' && /^\\\r?\n/.test(text.slice(i))) out += ' ';
        else out += text[i];
    }

    return out;
}

// What may stand between two string literals Python joins, and what opens one.
const BLANK = /\s+|\\\r?\n/y;
const LEAD = /[rRbBuUfFtT]{0,2}(?=['"])/y;

export function walrus(expression) {
    let out = '';
    let index = 0;

    while (index < expression.length) {
        const fields = [];
        const skip = atomic(expression, index, (from, to) => fields.push([from, to]));

        if (skip > 0) {
            // With its prefix, already written, `t"…"`: a t-string is handed
            // over whole (`walrusFields`), and so are the literals written next
            // to it, `t"a {x}" t"b"`, one string to Python.
            const prefix = /(?<![\p{L}\p{N}_])[rRbBuUfFtT]{1,2}$/u.exec(out)?.[0] ?? '';
            const comment = expression[index] === '#';
            const run = [[index - prefix.length, index + skip, fields]];

            index += skip;

            while (!comment) {
                let gap = index;

                for (;;) {
                    BLANK.lastIndex = gap;
                    if (BLANK.test(expression)) gap = BLANK.lastIndex;
                    else if (expression[gap] === '#') gap += atomic(expression, gap);
                    else break;
                }

                LEAD.lastIndex = gap;
                const lead = LEAD.exec(expression)?.[0];

                if (lead === undefined) break;

                const more = [];
                const length = atomic(expression, gap + lead.length, (from, to) => more.push([from, to]));

                run.push([gap, gap + lead.length + length, more]);
                index = gap + lead.length + length;
            }

            out = out.slice(0, out.length - prefix.length) + walrusFields(expression, run);
            continue;
        }

        const char = expression[index];

        // Only a *grouping* parenthesis, which is the form Python's grammar
        // forces in a lambda. One that opens a call belongs to the callee:
        // `f(x := 1)` is a call with an argument, and `f((x := 1))` is the form
        // that assigns.
        //
        // The space is why this is two lines rather than one. `f (x := 1)` is a
        // call in Python, whatever space stands before the parenthesis, and
        // `not (x := 1)` is the opposite case: a word before the space, and
        // still a grouping, because `not` cannot be called. So the trailing
        // whitespace is skipped and the word that remains is checked against
        // the keywords. The end of a name is read with the same Unicode classes
        // as `NAME` a few hundred lines up, and not with `\w`, so `café(x := 1)`
        // is a call as `cafe(x := 1)` is.
        const before = out.replace(/\s+$/, '');
        const grouping =
            !NAME_END.test(before) || KEYWORD_BEFORE.test(before);

        // And a list or a set, a display or a comprehension, whose elements
        // Python's grammar lets a walrus stand in bare: `[value := n for n in
        // xs]`, `{other := n for n in xs}`, `[value := 5, other := 6]`. Not a
        // subscript, which follows a name, a closing bracket or a string. Left
        // as written, the walrus was refused as one the page runs while it
        // renders, in a handler's own lambda.
        const display = (char === '[' || char === '{') && grouping && !before.endsWith('}');

        if ((char === '(' && grouping) || display) {
            // Each element of the group, not only the first. `(a := 1, b := 2)`
            // is the one expression Python has that assigns twice, and it is
            // what a handler needs: JavaScript reaches for its comma operator
            // there, which exists for the same reason: a `for` clause takes one
            // expression and you want two. Read from its start alone, the group
            // would take `1, b := 2` for the value and keep only the first
            // assignment.
            //
            // The parentheses are already required for a single assignment, so
            // the several-element form costs the author no new syntax.
            const close = closingPair(expression, index);
            const parts = close === -1 ? [] : arguments_(uncommented(expression.slice(index + 1, close)));

            if (parts.some((one) => walrusTarget(one))) {
                // **Or the parentheses are a generator's**, `(value := n for n
                // in xs)`, the walrus its element and the `for` its own clause:
                // the value ends where the clause begins, and the clause stays
                // in the parentheses, after the assignment. Taken for the value,
                // the clause went into the call, `__brycomp_assign("value", n for n in
                // xs)`, which Python refuses.
                let generator = false;

                const written = parts.map((one) => {
                    const found = walrusTarget(one);
                    if (!found) return walrus(one).trim();

                    const rest = one.slice(found.length);
                    const at =
                        parts.length === 1
                            ? atTopLevel(rest, (i) => FOR_CLAUSE.test(rest.slice(i)) && !NAME_BEFORE.test(rest.slice(0, i)))
                            : -1;
                    const clause = at === -1 ? '' : ` ${walrus(rest.slice(at)).trim()}`;
                    const value = walrus(at === -1 ? rest : rest.slice(0, at)).trim();

                    generator = at !== -1;

                    // A name goes through the namespace, which is what makes the
                    // signal fire. An attribute or a key is written where it
                    // lives, the attribute under the template's rule for a dot.
                    // The receiver and the key are expressions too, rewritten
                    // as the value is: `(rows[(chosen := 1)] := 7)` sets
                    // `chosen` as well. The value is evaluated first, as
                    // Python evaluates `=`'s, handed to a lambda whose body
                    // writes: an argument after the receiver, `(target().label
                    // := value())` called `target` first.
                    if (found.name) return `${CALLS.assign}("${pythonName(found.name)}", ${value})${clause}`;

                    const key = found.subscript ? walrus(found.key).trim() : found.key;
                    const write = found.subscript ? CALLS.setitem : CALLS.setattr;

                    return `(lambda __brycomp_given: ${write}(${walrus(found.object).trim()}, ${key}, __brycomp_given))((${value}))${clause}`;
                });

                // One element was a grouping parenthesis and goes with it;
                // several are a tuple, and Python keeps it one, as a generator
                // keeps its own, and a list or a set its bracket or its brace.
                out += display
                    ? `${char}${written.join(', ')}${expression[close]}`
                    : written.length > 1 || generator
                      ? `(${written.join(', ')})`
                      : written[0];
                index = close + 1;
                continue;
            }
        }

        out += char;
        index++;
    }

    return out;
}

// An f-string's fields are code, and a walrus in one writes the component's name
// as it does anywhere else in a handler: `f"{(count := 1)}"`. The text around
// them is kept. A field ending in `=` prints its own text, `(count := 1)=1`, so
// that text becomes a string field of its own, and the value follows with the
// `!r` the `=` implies when the field gives no conversion and no specification.
//
// A t-string keeps the text it was written with in its `Template`, the
// expression of each of its own fields and a debug field's label: written so,
// its `.expression` showed `__brycomp_assign("count", …)`, and a label a field
// of its own, an interpolation CPython has not. Handed to the runtime's
// `templateText` as written (`__brycomp_tstring`), as Brycomp hands one whose
// dot it rewrote, the `=` the `!r` it stands for. Every debug field of it, one
// left as written too: the label is handed over once, and not kept in the text
// as well. Literals written next to each other, `t"a {x}" t"b"`, are one
// string to Python and handed over in one call.
function walrusFields(source, run) {
    const template = run.some(([from, to]) => /t/i.test(/^[A-Za-z]*/.exec(source.slice(from, to))[0]));
    const fields = run.flatMap(([from, , found]) => {
        const own = template ? ownFields(source, from, found) : new Set();

        return found.map(([start, end]) => {
            const field = source.slice(start, end);
            // The conversion and the `=` read off the code alone: a comment
            // ending in one, `# update =`, is neither.
            const code = uncommented(field);
            const conversion = code.match(CONVERSION)?.[0] ?? '';
            const text = field.slice(0, field.length - conversion.length);
            const debug = code.slice(0, text.length).match(/(?<![=!<>])=\s*$/);
            const expression = debug ? text.slice(0, debug.index) : field;

            return { start, end, conversion, text, debug, expression, written: walrus(expression), mine: own.has(start) };
        });
    });
    const handed = template && fields.some((one) => one.written !== one.expression);
    const expressions = [];
    const labels = [];
    let out = '';
    let at = run[0][0];

    for (const { start, end, conversion, text, debug, expression, written, mine } of fields) {
        if (mine) {
            expressions.push(commentless(debug ? expression : text));
            labels.push(debug ? commentless(text) : '');
        }
        if (written === expression && !(handed && mine && debug)) continue;

        out += !debug
            ? source.slice(at, start) + written
            : mine
              ? `${source.slice(at, start)}${written}${conversion || (source[end] === ':' ? '' : '!r')}`
              : `${source.slice(at, start - 1)}{${JSON.stringify(commentless(text))}}{${written}${conversion || (source[end] === ':' ? '' : '!r')}`;
        at = end;
    }

    const literal = out + source.slice(at, run.at(-1)[1]);

    return handed ? `${CALLS.tstring}(${literal}, ${JSON.stringify(expressions)}, ${JSON.stringify(labels)})` : literal;
}

// A field's text as Python keeps it in its label and its expression: each
// comment dropped, the line it ended kept, `(n := 1) # note\n=` as
// `(n := 1) \n=`.
const commentless = (text) => replaceLiterals(text, (one) => (one[0] === '#' ? '' : one));

// The fields of a t-string's own braces, by where each starts, and not those of
// a format specification inside one, `{x:{width}}`: the literal's braces
// counted between the fields, a doubled one at the top a brace of text.
function ownFields(source, from, fields) {
    const own = new Set();
    let depth = 0;
    let at = from;

    for (const [start, end] of fields) {
        for (; at < start; at++) {
            const char = source[at];

            if ((char === '{' || char === '}') && depth === 0 && source[at + 1] === char) at++;
            else if (char === '{') depth++;
            else if (char === '}') depth--;
        }

        if (depth === 1) own.add(start);
        at = end;
    }

    return own;
}

// The markup of a component, and nothing else: Python is full of braces (dict
// literals, f-strings) and so is CSS, and rewriting a script's or a style's body
// would be catastrophic.
//
// In one piece, so the scopes it opens hold across every script and style in
// it: a `<style>` inside an `{#each}` cuts nothing, the loop's names reach the
// expressions after it, and a snippet declared below one is known above it.
// What is not markup is made inert text of its own length, so a position in
// what `transform` is handed counts on the file, which `offset` says the start
// of. A script or a style of the component is inert whole; a nested one is an
// element whose body alone is, its tag and its attributes being markup. Each
// goes back in once `transform` has rewritten the rest.
export function overMarkup(content, transform) {
    const inert = [];
    const outer = [INERT, INERT_ONE];
    let masked = '';
    let cut = 0;

    [INERT, INERT_ONE] = absentPair(content);

    try {
        for (const block of componentParts(content).blocks) {
            const [from, to] = block.top ? [block.index, block.index + block.text.length] : block.body;
            const text = content.slice(from, to);

            if (text === '') continue;

            inert.push(text);
            masked += content.slice(cut, from) + (text.length === 1 ? INERT_ONE : INERT + blank(text.slice(1, -1)) + INERT);
            cut = to;
        }

        const run = new RegExp(`${INERT}[^${INERT}]*${INERT}|${INERT_ONE}`, 'g');
        let next = 0;

        return transform(masked + content.slice(cut), 0).replace(run, () => inert[next++]);
    } finally {
        [INERT, INERT_ONE] = outer;
    }
}

// The two characters a script or a style stands as while the markup is walked,
// one for a body of one character: two the file does not hold, the first two
// control characters unless it does.
let INERT = '\u0001';
let INERT_ONE = '\u0002';

const absentPair = (content) => {
    const pair = [];

    for (let code = 1; pair.length < 2; code = code === 2 ? 0xe000 : code + 1) {
        const one = String.fromCharCode(code);

        if (!content.includes(one)) pair.push(one);
    }

    return pair;
};

// The blocks a component has, and its comments, found as Svelte's parser finds
// them: walking the markup with a comment, an expression and a tag stepped over
// whole. A `<style>` quoted in a Python string, `{f"<style>{x}</style>"}`, or
// in an attribute's value is text, and so is a `<script lang="py">` there:
// it declares no Python.
//
// Where a block stands says what it is. At the root, outside every element and
// every `{#…}`, a `<script>` or a `<style>` is the component's own (`top`): its
// attributes are static text, a quoted value read whole so a `>` inside one
// does not end the tag, and its body runs to the tag that closes it, which may
// hold whitespace before its `>`. Anywhere else it is an element like any
// other, whose attributes are markup and whose body alone is raw text, up to
// `</style>` exactly. A `<textarea>`'s content is text and expressions, and no
// tag in it opens anything. An element whose closing tag HTML lets an author
// omit is closed where Svelte closes it (`CLOSED_BY`): a `<p>` by the `<div>`
// after it, a `<li>` by the next `<li>`.
const ROOT_BLOCK = /<(script|style)((?:\s(?:[^>"']|"[^"]*"|'[^']*')*)?)>[\s\S]*?(<\/\1\s*>)/y;
const TEXTAREA_CLOSE = /<\/textarea(\s[^>]*)?>/iy;
const LOGIC = '{';

export function componentParts(content) {
    const blocks = [];
    const comments = [];
    const open = [];

    const element = (at) => {
        TAG_OPEN.lastIndex = at;
        const tag = TAG_OPEN.exec(content);

        if (tag === null) return at + 1;

        const [, closing, name] = tag;

        if (closing) {
            const opened = closedAt(open, name, LOGIC);

            if (opened !== -1) open.length = opened;
            return tagEnd(content, at);
        }

        if (closedBy(open.at(-1), name)) open.pop();

        if (open.length === 0 && (name === 'script' || name === 'style')) {
            ROOT_BLOCK.lastIndex = at;
            const block = ROOT_BLOCK.exec(content);

            if (block !== null) {
                const end = at + block[0].length;
                const body = [at + `<${name}${block[2]}>`.length, end - block[3].length];

                blocks.push({ top: true, index: at, text: block[0], name, attributes: block[2], closing: block[3], body });
                return end;
            }
        }

        const end = tagEnd(content, at);

        if (content[end - 2] === '/') return end;

        if (name === 'script' || name === 'style') {
            const close = content.indexOf(`</${name}>`, end);
            const stop = close === -1 ? content.length : close;
            const after = close === -1 ? stop : close + name.length + 3;

            blocks.push({
                top: false,
                index: at,
                text: content.slice(at, after),
                name,
                attributes: content.slice(at + 1 + name.length, end - 1),
                closing: content.slice(stop, after),
                body: [end, stop]
            });
            return after;
        }

        if (name === 'textarea') {
            for (let i = end; i < content.length; ) {
                TEXTAREA_CLOSE.lastIndex = i;
                if (TEXTAREA_CLOSE.test(content)) return TEXTAREA_CLOSE.lastIndex;
                i = content[i] === '{' ? pastBrace(content, i) : i + 1;
            }

            return content.length;
        }

        if (isComponent({ name }) || !VOID.has(name.toLowerCase())) open.push(name);
        return end;
    };

    for (let i = 0; i < content.length; ) {
        if (content.startsWith('<!--', i)) {
            const end = content.indexOf('-->', i + 4);
            const stop = end === -1 ? content.length : end + 3;

            comments.push({ index: i, text: content.slice(i, stop) });
            i = stop;
        } else if (content[i] === '{') {
            if (content[i + 1] === '#') open.push(LOGIC);
            else if (content[i + 1] === '/' && open.includes(LOGIC)) open.length = open.lastIndexOf(LOGIC);
            i = pastBrace(content, i);
        } else if (content[i] === '<') {
            i = element(i);
        } else {
            i++;
        }
    }

    return { blocks, comments };
}

// The elements an opening tag closes when it stands directly inside them,
// Svelte's `closing_tag_omitted`, from HTML's rules for omitting an end tag.
// Svelte's package does not export it, so this is a copy, which
// `tests/component-blocks.test.js` holds against Svelte's own on every name
// Svelte lists.
const CLOSED_BY = new Map([
    ['li', ['li']],
    ['dt', ['dt', 'dd']],
    ['dd', ['dt', 'dd']],
    [
        'p',
        [
            'address', 'article', 'aside', 'blockquote', 'div', 'dl', 'fieldset', 'footer', 'form',
            'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'main', 'menu', 'nav',
            'ol', 'p', 'pre', 'section', 'table', 'ul'
        ]
    ],
    ['rt', ['rt', 'rp']],
    ['rp', ['rt', 'rp']],
    ['optgroup', ['optgroup']],
    ['option', ['option', 'optgroup']],
    ['thead', ['tbody', 'tfoot']],
    ['tbody', ['tbody', 'tfoot']],
    ['tfoot', ['tbody']],
    ['tr', ['tr', 'tbody']],
    ['td', ['td', 'th', 'tr']],
    ['th', ['td', 'th', 'tr']]
]);

// The two halves of where an element closes, as Svelte's parser closes it, for
// the two readers that keep a stack of what is open (`componentParts`, `walk`).
// An opening `name` closes the element `parent` it stands in when HTML says so.
const closedBy = (parent, name) => CLOSED_BY.get(parent)?.includes(name) ?? false;

// A closing `</name>` closes the element of that name and every one opened
// inside it whose closing tag was left out, never past a block (`block`, the
// stack's mark for one): where the stack is cut, or -1 when nothing closes.
const closedAt = (stack, name, block) => {
    const at = stack.lastIndexOf(name);

    return at !== -1 && !stack.slice(at).includes(block) ? at : -1;
};

// Past the `{…}` that opens at `at`, or past its brace alone when nothing
// closes it: an unclosed brace is the walk's to refuse, by name.
const pastBrace = (content, at) => {
    const close = closingBrace(content, at);

    return close === -1 ? at + 1 : close + 1;
};

// Past the tag that opens at `at`: its quoted values, which may hold a `{…}`,
// and its `{…}`, read whole.
function tagEnd(content, at) {
    for (let i = at + 1; i < content.length; ) {
        const c = content[i];

        if (c === '>') return i + 1;
        if (c === '{') {
            i = pastBrace(content, i);
        } else if (c === '"' || c === "'") {
            let j = i + 1;

            while (j < content.length && content[j] !== c) j = content[j] === '{' ? pastBrace(content, j) : j + 1;
            i = j + 1;
        } else {
            i++;
        }
    }

    return content.length;
}

// `lang="py"` as an attribute of its own, and not as three letters inside
// another name: not `data-lang`, a hyphen being no word character. The value
// may be double-quoted, single-quoted or bare, which is the set Svelte's parser
// accepts and hands to the `script` hook as `attributes.lang`, and all three
// are read here.
//
// Whitespace around the `=` is read too, though a component written that way
// never runs: Svelte's parser refuses `<script lang = "py">` with `Expected
// token >`. Reading wide costs nothing and keeps this from being a second,
// narrower grammar.
//
// Read as attributes, name and value apart, and not as text: a value is not a
// name, so `generics="T extends { module: string }"` declares no module and a
// `lang=py` inside another attribute's value declares no Python.
const ATTRIBUTE = /([^\s=/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+)))?/g;

export const attributesOf = (text) => {
    const found = new Map();
    for (const [, name, double, single, bare] of text.matchAll(ATTRIBUTE)) {
        found.set(name.toLowerCase(), double ?? single ?? bare ?? true);
    }
    return found;
};

// The short name of the language, as `lang="ts"` and `lang="scss"` write theirs.
export const PYTHON_LANG = 'py';

export const declaresPython = (text) => attributesOf(text).get('lang') === PYTHON_LANG;

// Where a file's Python script block begins, where its body does, past the
// tag's own `>`, where the body ends, at the tag that really closes it and not
// at a `"</scriptx>"` the Python holds, and how it is closed, or `null` for a
// file that declares none.
//
// Read from the component's own blocks, never from the text of the whole file:
// a JavaScript component holding `const example = '<script lang="py">'`, a
// string, a doc page, a code sample, declares nothing, and neither does a tag
// quoted in a `<style>` body, in an expression or in a comment, nor a script
// nested in an element, which is one.
export function pythonScript(content) {
    const block = componentScript(content, declaresPython);

    if (block === undefined) return null;

    return { index: block.index, body: block.body[0], end: block.body[1], closing: block.closing };
}

// The component's own `<script>` whose attributes `declares` accepts.
const componentScript = (content, declares) =>
    componentParts(content).blocks.find(({ top, name, attributes }) => top && name === 'script' && declares(attributes));

// Where a `<script lang="py">` stands that is not the component's, inside an
// element or a block, or `-1`: Svelte reads it as an element of the page.
export const strayPythonScript = (content) =>
    componentParts(content).blocks.find(({ top, name, attributes }) => !top && name === 'script' && declaresPython(attributes))
        ?.index ?? -1;

// `bind:` needs to read *and* write, which no single expression can do. Svelte
// takes a pair for exactly that, `bind:value={() => v, (n) => v = n}`, so the
// value is compiled twice: once as an expression, once as an assignment target.
// A bare name barely notices, being written the same way in both languages; what
// this buys is `bind:value={row.name}`, a member expression read by Python's
// rules, so the dot finds a dict's key.
//
// Every other directive (`use:`, the transition family, `class:`, `style:`)
// takes an ordinary *value*, and takes a Python one.
const DIRECTIVE = /^bind:/;

// `bind:group` refuses the pair: Svelte works out which inputs form one group
// from the *text* of the expression, and two anonymous functions have none. So it
// does not become a pair, it becomes an action, and the group stops needing an
// identity at all: each input computes its own `checked` from the same target.
//
// And it keeps the write on Python's path: Svelte's own version writes the value
// with a plain JavaScript assignment, which lands on the object but never
// reaches `$B.$setitem`, so nothing would re-render.
//
// The directive's whole name: a word boundary ends it before a hyphen or a
// letter past ASCII, and `bind:group-size`, a component's prop, or `bind:groupé`
// became a group.
const GROUP_DIRECTIVE = /^bind:group$/;

// The shorthand: `bind:value` with no `={…}` is Svelte's way of writing
// `bind:value={value}`. Left as written, Svelte would bind its own `let` for the
// name, the raw signal cell rather than Python's, since the scanner looks for an
// `=` and finds none. So the shorthand is expanded before anything else looks
// at the tag, and the long form is the only one the rest of this pass has to
// know about. The same
// holds for `class:active` and `style:color`, whose unexpanded read is
// JavaScript's truth of the raw cell: None and `[]` are objects, so both set
// the class.
// The name a shorthand holds, `{name}` or `bind:name`: a name, or Svelte's with
// its `$`. The directive is the whole attribute, after what ends the one before
// it, a space, a quote or a brace (`ATTRIBUTE_CHAR`, written out since it comes
// later): `data-bind:group` is an attribute of that name to Svelte, and was made
// a group action.
const SHORT_NAME = `[\\p{XID_Start}_$][${NAME_CHAR}$]*`;
const SHORTHAND = new RegExp(`(?<=^|[\\s=/>"'}])((bind|class|style):(${SHORT_NAME}))(\\|important)?$`, 'u');
const SHORTHAND_ATTRIBUTE = new RegExp(`^${SHORT_NAME}$`, 'u');

// The action the generated script defines for it. Named here and emitted there,
// like `__brycomp_event`.
const GROUP_ACTION = CALLS.group;

// The setter's parameter. Generated, so it only has to avoid the author's names.
const BOUND_VALUE = '__brycomp_value';

// A name the markup declares and a `bind:group` writes, `{picked = []}` then
// `bind:group={picked}`, gets a token declared beside it under this prefix: the
// cell's own identity. Each row of an `{#each}` declares its own cell, and two
// rows may hold equal values, `0` or one shared list, so the value cannot tell
// their groups apart and the token does. Svelte keeps such rows apart too.
const CELL = '__brycomp_cell_';

// The index an `{#each}` is given when a `bind:group` inside it needs one and
// the author wrote none, this prefix and the block's scope. Svelte keeps a
// group per iteration, by index: two rows holding one object are two groups,
// which the values they hold cannot tell apart.
const EACH_INDEX = '__brycomp_index_';

// What an `{#each}` walks, declared beside it under this prefix and the block's
// scope (`__brycomp_collection`, which the compiler writes).
const EACH_ROWS = '__brycomp_rows_';

// The names a `bind:group` writes as a whole, `bind:group={picked}` or the
// shorthand `bind:group`, read off the markup before the walk: a declaration
// comes before the binding that writes it, and has to know. Read as Python
// reads them, as the binding reads its target (`bareName`): `(picked)` and
// `picked # chosen` write `picked`. The directive whole, an attribute of its
// own: not `data-bind:group`, nor `bind:group-size`.
const GROUPED = /(?<=^|[\s"'}/])bind:group(?=[\s=/>]|$)(?:\s*=\s*["']?\{([^{}]*)\})?/gu;
const groupedNames = (markup) =>
    new Set(
        [...markup.matchAll(GROUPED)]
            .map(([, expr]) => bareName(expr ?? 'group'))
            .filter((name) => name !== null)
            .map(pythonName)
    );

// The module namespace the compiler binds beside the template. Named here and
// emitted there, like `GROUP_ACTION`: the two have to agree.
const NAMESPACE = '__brycomp_py';

// And the converter it crosses on its way into Python, named here and imported
// there, like `GROUP_ACTION`.
//
// Every runtime name the generated code uses carries a `__`, and this is why: a
// component's own declarations live in the same scope as that import, so a bare
// `pyBind` or `follow` would be a word an author could not use for a name of
// their own: `group`, `init`, `track` and `schedule` are words a Python author
// writes.
const BIND_VALUE = '__brycomp_pyBind';

// The same crossing for the array a `<select multiple>` writes back.
const SELECTED_VALUE = '__brycomp_pybridge.selected';

// The subscriber every compiled expression calls on the names it reads.
const FOLLOW = '__brycomp_follow';

// How a value handed into Python is read, a snippet's parameter here as a
// context's value in `get_context`.
const RECEIVED = '__brycomp_pybridge.received';

// What a snippet's announcement is held under, numbered per snippet, since a
// snippet inside another reads the outer one's parameters too.
const SNIPPET_FRAME = '__brycomp_snippet_';

// What a `{@debug}` hands Svelte's under each name, numbered per name.
const DEBUGGED = '__brycomp_debugged_';

// The whitespace from where it is asked for.
const SPACE_AT = /\s*/y;

// A `{@debug}` that names something, the one this pass rewrites.
const NAMED_DEBUG = /^\{\s*@debug\s+[^\s}]/;

// Whether nothing stands before what comes next in its fragment: what has been
// written ends with an element's opening tag or a block's, whitespace aside. The
// component's script and style, inert there (`overMarkup`), are no nodes of it.
const opensFragment = (written) => {
    const text = written.trimEnd();

    if (text.endsWith(INERT_ONE)) return opensFragment(text.slice(0, -1));
    if (text.endsWith(INERT)) return opensFragment(text.slice(0, text.lastIndexOf(INERT, text.length - 2)));
    if (text.endsWith('}')) {
        // A declaration is no node either, nor what this pass writes as one, the
        // frame of a snippet among them: what stands before it decides.
        let at = text.length - 1;

        for (let depth = 0; at >= 0; at--) {
            if (text[at] === '}') depth++;
            else if (text[at] === '{' && --depth === 0) break;
        }

        const tag = text.slice(at);

        if (/^\{@?(?:let|const)\s/.test(tag)) return opensFragment(text.slice(0, at));

        return /^\{[#:]/.test(tag);
    }
    if (!text.endsWith('>')) return text === '';

    // The tag this `>` closes, back to its `<`, past what a quoted value holds:
    // a `>` met first, or no `<` at all, and it is the text's, `Go ->`, which
    // stands before what comes next. Read as a tag's, `<p>Go ->` opened the
    // fragment, and `x ->` alone had no tag to name.
    let at = text.length - 2;

    for (let quote = null; at >= 0; at--) {
        const char = text[at];

        if (quote !== null) {
            if (char === quote) quote = null;
        } else if (char === '"' || char === "'") {
            quote = char;
        } else if (char === '>') {
            return false;
        } else if (char === '<') {
            break;
        }
    }

    const opening = text.slice(at);

    if (at < 0 || !/^<[a-zA-Z/!]/.test(opening)) return false;

    return !/^<\/|^<!|\/>$/.test(opening) && !VOID.has(opening.match(/^<([^\s/>]*)/)[1].toLowerCase());
};

// The plain parameter Svelte hands a snippet's argument by, one per position,
// which the snippet takes apart itself (`snippetParameters`).
const SNIPPET_ARGUMENT = '__brycomp_argument_';

// A handler takes a *callable*, and Python's is `lambda`. So its value is
// compiled as Python like everything else, and what the expression yields is
// wrapped for JavaScript: `pyHandler` reads the signature Brython recorded,
// trims the call to the arity the author declared and converts the arguments,
// which is what lets `lambda: choose(pep)` ignore the DOM event it is handed
// while `lambda e: read(e.target.value)` receives it.
//
// Which attribute is one is Svelte's rule (`is_event_attribute`): any whose name
// starts with `on`. `onMyEvent` listens to `MyEvent` there, and was handed the
// Python callable raw, its `:=` unwritten and its coroutine never run.
const HANDLER = /^on/;

// The wrapper the generated script defines for handlers. Named here and emitted
// there, so the two have to agree: it exists to carry the component's line
// offset, which the markup pass runs too early to know.
const EVENT_WRAPPER = CALLS.event;

// And for `{@attach}`, whose return value has a consumer a handler's has not:
// Svelte keeps it as the attachment's cleanup.
const ATTACH_WRAPPER = CALLS.attach;

// `class:many={…}` is read for truthiness, so it needs Python's: an empty list
// is false here and true in JavaScript, exactly as in `{#if}`.
const CLASS_DIRECTIVE = /^class:/;

// On an element, and only there: a component's prop of the same name is the
// author's own value, handed on as it is. `<svelte:element>` makes one. An
// element is what Svelte reads as one, a tag that is neither a component nor
// one of its `svelte:` tags, so the answer is `isComponent`'s: asked of a
// lowercase first letter, it left `<Dashed-Tag>`, an element to Svelte, with
// no wrapper, and its `class={…}` read with JavaScript's truth.
const onElement = (tag) =>
    tag !== null && !isComponent(tag) && (tag.name === 'svelte:element' || !tag.name.startsWith('svelte:'));

// The wrapper an attribute of this name goes through on this tag, or null: the
// one decision every way of writing an attribute asks for. On a custom element
// (`custom`) a name of the boolean table, `hidden` among them, is a property's,
// which Svelte sets to the value as it is (`set_custom_element_data`):
// `open={rows}` on `<my-list>` was handed the truth of the list, where Svelte
// hands the list. `class` stays Svelte's `clsx` there too.
const TRUTH_WRAPPERS = new Set([CALLS.truthy, CALLS.hidden]);

// The names an attribute of the table is spelled by.
const TRUTH_NAMES = [...BOOLEAN_ATTRIBUTES, ...BOOLEAN_PROPERTIES, 'hidden'];

const wrapperFor = (name, tag, custom = false) => {
    const wrapper = onElement(tag) ? attributeWrapper(name) : null;

    return custom && TRUTH_WRAPPERS.has(wrapper) ? null : wrapper;
};

// Svelte 4 slot syntax, which `{#snippet}` replaced. Neither spelling is an
// expression: `let:item={row}` takes a binding pattern the way `bind:` does, and
// `let:item` on its own declares a name for the slot's body. Neither can be
// compiled as a value, so both are refused with what replaces them.
const LET_DIRECTIVE = /^let:/;

// Whether an attribute name is one the ladder below has a rule for. Svelte 5
// reads `bind:value={x}` and `bind:value="{x}"` as the same thing, and its own
// fixtures write the quoted form, so both spellings reach the same rules: the
// question is asked once, here, before either branch runs.

// What an attribute's name is made of, one answer for every site that asks.
//
// HTML lets an attribute follow a quoted value with no space between them, and
// Svelte's parser follows HTML, so `<b title="y"onclick={go}>` is two
// attributes. The class excludes the quote: a name read as `"y"onclick` would
// match no rule, and a handler would go unwrapped, a binding without its
// write-back, a `class:` without its truthiness and `let:` without its refusal.
// So does a brace, for the same reason after a spread, an attachment or a
// shorthand: `{**attrs}disabled={x}` is the attribute `disabled`, which read as
// `{**attrs}disabled` lost its truth, a disabled button for an empty list.
//
// The three patterns below are built from the class rather than each carrying
// their own.
const ATTRIBUTE_CHAR = '[^\\s{}=/>"\']';

// The `\s*` on either side of the `=` is load-bearing too: Svelte accepts
// `on:click= {foo}`, and its own parser fixture `attribute-with-whitespace` is
// that line, and it reads `title = {x}` as well, whitespace allowed before the
// `=` as after it. Both are the attribute `title`, not a shorthand to expand.
const ATTRIBUTE_NAME = new RegExp(`(${ATTRIBUTE_CHAR}+)\\s*=\\s*$`);

// And the name with no value after it, which is where the shorthand and the
// `let:` refusal read it.
const BARE_ATTRIBUTE = new RegExp(`(${ATTRIBUTE_CHAR}+)$`);

// A name, its `=`, and an unquoted value already begun: what sits before the
// brace of `style:color=red{variable}`. Built from the same class as the three
// above, since it is the same question asked at a fourth place; the value holds
// braces, those of the interpolations before this one, `style:color=r{a}e{b}`.
const UNQUOTED_VALUE = new RegExp(`(${ATTRIBUTE_CHAR}+)\\s*=\\s*[^\\s=/>"']+$`);

const directive = (name) =>
    DIRECTIVE.test(name) ||
    HANDLER.test(name) ||
    CLASS_DIRECTIVE.test(name) ||
    LET_DIRECTIVE.test(name);

// `bind:value="{x}"`: a directive whose value is one interpolation and nothing
// else. Svelte concatenates anything else into a string, so `class="a {b}"` is
// text and stays text; only the lone form can drop its quotes and be read as the
// bare spelling.
function loneInterpolation(markup, at, closing) {
    if (markup[at + 1] !== '{') return -1;

    const end = closing(markup, at + 1);

    return end !== -1 && markup[end + 1] === markup[at] ? end + 1 : -1;
}

// The tag's own `value`, for the group action, which is the one place a
// directive has to know something about the attribute beside it.
//
// An element's `value` property is text, so what a group reads off the node is
// the spelling of the author's value rather than the value: `value={1}` comes
// back as "1". The typed one is not on the node either. Svelte keeps it on the
// hidden `__value` property, but only for an element it sees a group binding on
// (`needs_special_value_handling` in its RegularElement visitor), and ours
// carries an action instead. So the value is read from the source here and
// handed to the action.
//
// The braced spelling carries the value; a quoted one is text Svelte
// concatenates, and the node's own value is right for it *at the moment it is
// read*. It changes, though: `value="item-{label}"` has to re-run the action
// when `label` does.
//
// So both spellings are reported, told apart by `braced`, and the caller makes a
// dependency out of the quoted one.
//
// Returns the range rather than the text, so the caller can compile it as the
// expression it is, at the position it sits at.
// The text a literal part of an attribute value stands for, its character
// references decoded. Asked of Svelte's parser rather than of a table written
// here, so the answer is the one the node's attribute gets. The part holds
// neither its own quote, which would have closed the attribute, nor a brace,
// which would have opened an interpolation.
function attributeText(literal, quote) {
    const [element] = parse(`<a b=${quote}${literal}${quote}></a>`, { modern: true }).fragment.nodes;

    return element.attributes[0].value.map((one) => one.data).join('');
}

// A directive that names a function, its head a name or a dotted path, and a
// transition's modifiers after it: `in:fades.typewriter|global`. Only the five
// that name one: `class:` and `style:` name a property, and `bind:` a target.
const DIRECTIVE_HEAD = new RegExp(
    `(use|transition|in|out|animate):(${NAME}(?:\\.${NAME})*)((?:\\|[\\w-]+)*)(?![${NAME_CHAR}.])`,
    'uy'
);

// Where an attribute can begin: after a space, or straight after the quote or
// brace that closed the one before it, as Svelte reads `title="a"use:x`.
//
// And never in a value: `title = {checked}` is `title`'s value, which the
// blanks Svelte allows around the `=` set apart from it, and no shorthand, and
// `title = use:x` no directive. Taken for `{checked}`, a box whose group was
// checked by the value was crossed, on a server, without its `checked`, and
// `title = {value}` before `value="a"` bound the title's value to the group.
const ATTRIBUTE_START = /[\s"'}]/;

const attributeStarts = (markup, at) => {
    if (!ATTRIBUTE_START.test(markup[at - 1])) return false;

    let before = at - 1;

    while (before >= 0 && /\s/.test(markup[before])) before -= 1;

    return markup[before] !== '=';
};

// The `=` a name is followed by, past the whitespace Svelte allows before it.
const EQUALS_AHEAD = /\s*=/y;

// The runtime function each kind is handed to, under the name the component
// imports it by: the three differ in where Svelte puts the payload.
const DIRECTIVE_ADAPTER = {
    use: '__brycomp_directiveAction',
    transition: '__brycomp_directiveTransition',
    in: '__brycomp_directiveTransition',
    out: '__brycomp_directiveTransition',
    animate: '__brycomp_directiveAnimate'
};

// A tag's attribute in the unquoted spelling, `type=checkbox` or `value=a`,
// which HTML and Svelte take as the quoted one: the value runs to what ends it
// in Svelte's parser, a space, a quote, `=`, `<`, `>`, a backtick or `/>`, and
// holds no interpolation, which Svelte refuses there
// (`attribute_unquoted_sequence`). Its `quote` is empty. Read only by quote
// and brace, it was no attribute: a checkbox so typed was taken for a radio,
// and a value so written for none, and the server checked no box.
const UNQUOTED_END = /[\s"'=<>`{]/;

function unquotedEnd(markup, at) {
    while (at < markup.length && !UNQUOTED_END.test(markup[at]) && !markup.startsWith('/>', at)) at += 1;

    return at;
}

function tagValue(markup, from, name = 'value') {
    const named = (found) => found === name;

    for (let at = from; at < markup.length && markup[at] !== '>'; ) {
        const char = markup[at];

        if (char === '=' && named((markup.slice(from, at + 1).match(ATTRIBUTE_NAME) || [])[1])) {
            const start = at + 1 + markup.slice(at + 1).match(/^\s*/)[0].length;

            if (!['"', "'", '{'].includes(markup[start])) return { start, end: unquotedEnd(markup, start), braced: false, quote: '' };
        }

        if (char !== '"' && char !== "'" && char !== '{') {
            at += 1;
            continue;
        }

        const end = valueEnd(markup, at);

        if (end === -1) return null;
        if (named((markup.slice(from, at).match(ATTRIBUTE_NAME) || [])[1])) {
            return { start: at + 1, end, braced: char === '{', quote: char === '{' ? '' : char };
        }

        // The shorthand, `{value}`, which is `value={value}`.
        if (char === '{' && attributeStarts(markup, at) && named(markup.slice(at + 1, end).trim())) {
            return { start: at + 1, end, braced: true, quote: '' };
        }

        at = end + 1;
    }

    return null;
}

// Where an attribute value opened at `at`, by a quote or a brace, ends, or -1.
// The quote that closes it, not the first one written: `value="{data["id"]}"`
// holds two inside an interpolation, which is skipped whole, as the main pass
// skips it.
function valueEnd(markup, at) {
    const quote = markup[at];

    if (quote === '{') return closingBrace(markup, at);

    let end = at + 1;

    while (end < markup.length && markup[end] !== quote) {
        if (markup[end] === '{') {
            const closed = closingBrace(markup, end);

            if (closed === -1) return -1;
            end = closed;
        }

        end += 1;
    }

    return end < markup.length ? end : -1;
}

// The words of a tag's attributes in the order written, read from its start to
// its `>`, each value skipped whole, so a name written inside one is not
// counted: the names, the shorthand's, `{checked}`, which is
// `checked={checked}`, as the walk expands it, and each spread, `{**attrs}`,
// which may give it any attribute, as `SPREAD_WORD`. Skipped with the values,
// `{checked}` beside `bind:group` was given a second `checked`, which Svelte
// refused, and `{MULTIPLE}` made a select whose choices came back no list. An
// unquoted value too, read as Svelte reads it (`unquotedEnd`): `class=multiple`
// made a select multiple, `title=checked` a box checked, `title=is` a custom
// element.
const SPREAD_WORD = '{**}';

// `spreads`, when given, takes each spread's text, `**attrs`, in the order of
// its `SPREAD_WORD`.
function tagWords(markup, from, spreads = undefined) {
    let words = '';

    for (let at = from; at < markup.length && markup[at] !== '>'; ) {
        const char = markup[at];

        if (char === '=') {
            let start = at + 1;

            while (start < markup.length && /\s/.test(markup[start])) start += 1;

            words += ' ';
            at = ['"', "'", '{'].includes(markup[start]) ? start : unquotedEnd(markup, start);
            continue;
        }

        if (char !== '"' && char !== "'" && char !== '{') {
            words += char;
            at += 1;
            continue;
        }

        const end = valueEnd(markup, at);

        if (end === -1) break;

        const inner = char === '{' && attributeStarts(markup, at) ? markup.slice(at + 1, end).trim() : '';

        if (!SHORTHAND_ATTRIBUTE.test(inner) && SPREAD(inner)) spreads?.push(inner);
        words += SHORTHAND_ATTRIBUTE.test(inner) ? ` ${inner} ` : SPREAD(inner) ? ` ${SPREAD_WORD} ` : ' ';
        at = end + 1;
    }

    return words.match(new RegExp(`${ATTRIBUTE_CHAR}+|\\{\\*\\*\\}`, 'g'))?.map((word) => word.toLowerCase()) ?? [];
}

function tagNames(markup, from) {
    return new Set(tagWords(markup, from).filter((word) => word !== SPREAD_WORD));
}

function tagSpreads(markup, from) {
    return tagWords(markup, from).includes(SPREAD_WORD);
}

// What makes a `<select>` multiple, as Svelte merges a tag's attributes, the
// last written winning: its own `multiple` written after every spread
// (`'multiple'`), a spread after it or without it, whose object may say either
// and leaves it to the element (`'element'`), or neither (`'single'`). Taken
// from the name alone, `multiple {**attrs}` was read as multiple while
// `attrs` turned it off, and an option holding a list lost its selection.
function selectMode(markup, from) {
    const words = tagWords(markup, from);
    const multiple = words.lastIndexOf('multiple');
    const spread = words.lastIndexOf(SPREAD_WORD);

    return multiple > spread ? 'multiple' : spread > multiple ? 'element' : 'single';
}

// The elements HTML closes by itself, which therefore open no body and no
// scope. A component is never one of them.
const VOID = new Set([
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

// Svelte's own rule for telling a component from an element: a name its
// `regex_valid_component_name` takes whole, a capital first letter and no
// character a name cannot hold, or names joined by dots; or one of the two
// `svelte:` forms that stand for a component. `svelte:element` renders an
// element and is not one of them. The capital is Unicode's, `\p{Lu}`:
// `<Étiquette>` and `<Δ>` are components. Read off its first letter, a tag
// such as `<My-Card>`, an element to Svelte, was a component, and its name the
// Python expression `My - Card`.
//
// It is what `bind:group` has to ask before rewriting itself into an action.
// Every word of the argument for that rewrite is about `<input>`: Svelte works
// out which inputs form one group from the *text* of the expression, so a
// getter/setter pair has nothing to compare. A component has no group machinery
// at all (Svelte reads `bind:group={x}` there as the prop of that name), and it
// refuses `use:` outright.
const COMPONENT =
    /^(?:\p{Lu}[$‌‍\p{ID_Continue}.]*|\p{ID_Start}[$‌‍\p{ID_Continue}]*(?:\.[$‌‍\p{ID_Continue}]+)+|svelte:(?:component|self))$/u;

const isComponent = (tag) => tag !== null && COMPONENT.test(tag.name);

const identifiers = (text) => [...text.matchAll(new RegExp(NAME, 'gu'))].map((m) => m[0]);

// One entry of a declaration that destructures: a snippet's parameter, and the
// target of an `{#each}`. Either may be a name, a pattern Svelte takes apart,
// or either of those carrying a default.
//
// **A default may sit at any depth.** Svelte's own compiler takes
// `[value = 1]`, `{ a = 1 }` and `{ a: { b = 1 } }` in both positions and
// refuses only a rest parameter, so each default is compiled wherever it sits:
// one left as written would hand Svelte a JavaScript `True`.
//
// And a name is collected only where a name is *bound*, which is what a walk
// that knows a default from a target can say and a regular expression cannot:
// the `True` of a default is no name of the block.
//
// `tuple` is the `{#each}` half of the job, and it is done here rather than
// beside it for the reason the rest of this walk exists. `for k, v in
// d.items()` is how Python unpacks and `as (k, v)` is how it reads, so a
// parenthesised group becomes the brackets Svelte destructures with. The walk
// translates the delimiters it recognises and leaves an expression alone,
// because an expression leaves through `call` before its parentheses are ever
// looked at: `as (a, b=len(x))` keeps `len(x)`.
function parameterPattern(part, call, names, tuple, unpack) {
    const at = atTopLevel(part, (i) => part[i] === '=');

    // `x=expr`, and `[x]=expr` too: what carries the default may be a pattern
    // itself, so the left half goes back through this walk rather than to
    // `identifiers`.
    if (at !== -1) {
        const left = part.slice(0, at);
        const fallback = part.slice(at + 1);

        // **A default after a row unpacked by key or around a star** waits for
        // it. `[{first}, second=first]` unpacks `first` into a `{@const}` after
        // the pattern, while JavaScript takes the default as it takes the
        // pattern apart, before: `Cannot access 'first' before
        // initialization`, where Svelte's own pattern gives `7|7`. So the
        // element stands under an alias, and its default is a `{@const}` in
        // its turn, taken where the alias is `undefined`, as JavaScript takes
        // one; a target that is a pattern is taken apart from what that holds,
        // after it.
        //
        // Every default after such a row, whatever it reads: what it reads is
        // a Python expression, whose names are compared the way Python
        // compares them (`ﬁrst` is `first`) only once compiled, and a default
        // read in its turn answers the same as one read with the pattern.
        if (unpack.bound.size > 0) {
            const alias = unpack.alias();
            const before = names.length;
            const slot = unpack.consts.length;

            unpack.aliases.push(alias);
            unpack.consts.push(null);

            const named = new RegExp(`^\\s*${NAME}\\s*$`, 'u').test(left);
            const target = named ? left.trim() : parameterPattern(left, call, names, tuple, unpack).trim();

            if (named) names.push(target);

            unpack.consts[slot] = { target, missing: alias, fallback };

            for (const one of names.slice(before)) unpack.bound.add(one);

            return `${left.slice(0, left.length - left.trimStart().length)}${alias}`;
        }

        const target = parameterPattern(left, call, names, tuple, unpack);

        return `${target}= ${call(fallback, '', undefined, 'lazy')}`;
    }

    // The spacing the author wrote is theirs, and only the middle is rebuilt.
    const trimmed = part.trim();
    const lead = part.slice(0, part.length - part.trimStart().length);
    const tail = part.slice(part.trimEnd().length);

    // What follows a trailing comma, `[a, b,]`: nothing to bind, and the comma
    // stays, which JavaScript reads the same way.
    if (trimmed === '') return part;

    // A rest where none can stand, or Python's Ellipsis, which is no target:
    // the brackets and the braces that unpack a row take their rest themselves.
    if (trimmed.startsWith('*') || trimmed.startsWith('...')) unpack.refuse(misplaced(trimmed));

    const close = CLOSES[trimmed[0]] === undefined ? -1 : closingPair(trimmed, 0);

    // A pattern: the same question, one level down, for each of its elements.
    //
    // **And only when the group is the whole entry.** A computed key opens with
    // a bracket too, `[field.upper()]: value`, so a group with anything after
    // it is not a pattern: its expression is a key, not a list of targets.
    if (close === trimmed.length - 1 && trimmed[0] === '{') {
        return `${lead}${unpackByKey(trimmed.slice(1, close), call, names, tuple, unpack)}${tail}`;
    }

    if (close === trimmed.length - 1) {
        const parts = arguments_(trimmed.slice(1, close));

        // Parentheses with no comma inside group, as Python reads them, and
        // make no tuple: `((a, b))` is `(a, b)` and `(a)` is `a`.
        if (tuple && trimmed[0] === '(' && parts.length === 1 && parts[0].trim() !== '') {
            return `${lead}${parameterPattern(parts[0], call, names, tuple, unpack)}${tail}`;
        }

        const positional = trimmed[0] === '[' || (tuple && trimmed[0] === '(');

        if (positional && parts.some((one) => one.trim().startsWith('*'))) {
            return `${lead}${unpackStarred(parts, call, names, tuple, unpack)}${tail}`;
        }
        if (positional) return `${lead}${unpackPositional(parts, call, names, tuple, unpack)}${tail}`;

        const inside = parts.map((one) => parameterPattern(one, call, names, tuple, unpack)).join(',');

        const [opened, closed] =
            tuple && trimmed[0] === '(' ? ['[', ']'] : [trimmed[0], trimmed[close]];

        return `${lead}${opened}${inside}${closed}${tail}`;
    }

    names.push(...identifiers(trimmed));

    return part;
}

// The name a row unpacked by key stands under, inside the block that unpacks it.
const UNPACKED = '__brycomp_unpacked_';

// `[first, second]`: a row unpacked by position, which Svelte destructures in
// JavaScript, asking the row for JavaScript's protocol, which a `range`, a
// generator or an instance that defines its own iteration do not have: the row was empty on a
// page, or raised on the server. So the brackets become one name, the row as
// given; the row is taken apart once, as Svelte's `to_array` takes one and as
// Python walks one of Python's, as far as the pattern names positions
// (`__brycomp_pybridge.positional`); and each element is read off it where it is read,
// a default held as Svelte holds one, read once (`orDefault`). The one rule of
// every positional pattern, a snippet's, an `{#each}`'s, a `then`'s and one
// inside braces or brackets alike, where each had its own.
function unpackPositional(parts, call, names, tuple, unpack) {
    const alias = unpack.alias();
    const row = unpack.alias();
    const before = names.length;

    // As far as the pattern names positions, a hole being one and what follows
    // a trailing comma none, as JavaScript counts them.
    const named = parts.length > 0 && parts.at(-1).trim() === '' ? parts.length - 1 : parts.length;

    unpack.aliases.push(alias, row);
    unpack.rows.add(alias);
    unpack.consts.push({ target: row, js: `__brycomp_pybridge.positional(${alias}, ${named})`, once: true });

    // The defaults, each with the names the elements after it bind.
    const defaults = [];

    parts.slice(0, named).forEach((part, at) => {
        const text = part.trim();

        if (text === '') return;

        // Followed, as a block's names are: a row changed in place changes the
        // element read off it.
        const read = `${FOLLOW}(${row})[${at}]`;
        const equals = atTopLevel(text, (i) => text[i] === '=');
        const left = (equals === -1 ? text : text.slice(0, equals)).trim();

        // The slot is taken before the target is walked, since a pattern there
        // reads the value this one binds.
        const slot = unpack.consts.length;
        const from = names.length;

        unpack.consts.push(null);

        const bare = DECLARED_NAME.test(left);
        const target = bare ? left : parameterPattern(left, call, names, tuple, unpack).trim();

        if (bare) names.push(left);

        // The default compiled where its entry is, once the names before it
        // are bound (`entryValue`), as a default that waits for its row is. A
        // positional pattern's alias is held, as Svelte holds the `to_array` of
        // one, a derived its own rows are read off by name. A pattern by key is
        // read off its slot again, as Svelte reads `[{first}]`'s `first` off
        // the row's current element: held, it kept the object a library had
        // since replaced in the array; its own fields are read again in their
        // turn.
        const keyed = left.startsWith('{');

        unpack.consts[slot] =
            equals === -1
                ? { target, js: read, ...(bare || keyed ? {} : { once: true }) }
                : { target, js: read, fallback: text.slice(equals + 1), once: true };

        for (const one of defaults) one.ahead.push(...names.slice(from));
        if (equals !== -1) defaults.push(Object.assign(unpack.consts[slot], { ahead: [] }));
    });

    // What each default reaches ahead, the names it reads that an element after
    // it binds, each with what reads it once it is bound (`notYetBound`): a
    // bare element of this row is read off its slot, as every read of it is,
    // so that it is read again where it is read; any other name is held, a
    // derived its late read names. Held where it was read again, a reference
    // a default made in passing froze every read of the field.
    for (const one of defaults) {
        const read = new Set(freeNames(one.fallback).map(pythonName));

        one.reaches = one.ahead
            .filter((name) => read.has(pythonName(name)))
            .map((name) => {
                const own = unpack.consts.find((held) => held !== null && held.target === name);

                if (own?.js !== undefined && own.fallback === undefined && own.once !== true) return { name, read: own.js };
                if (own !== undefined) own.once = true;

                return { name, read: name };
            });
    }

    for (const one of names.slice(before)) unpack.bound.add(one);

    return alias;
}

// What one declaration list unpacks by key or around a starred name, gathered
// while its patterns are walked: the aliases standing where the braces or the
// brackets stood, in order, and the `{@const}` lines that read them. `refuse`
// throws a pattern's refusal at the block that declares it.
const unpacker = (refuse) => {
    let next = 0;

    // `rows`, the aliases a positional pattern takes apart (`unpackPositional`).
    return { alias: () => `${UNPACKED}${next++}`, aliases: [], consts: [], bound: new Set(), rows: new Set(), refuse };
};

// A target is Python's: `**rest` takes the rest of a row by key, `*rest` the
// rest by position, and `...` is the Ellipsis, which nothing is assigned to.
const ELLIPSIS =
    "cannot assign to Ellipsis: `...` is Python's Ellipsis, not a rest. The rest of a row " +
    'is `**rest` by key and `*rest` by position';

// What a rest written where none can stand is told, in Python's words where
// Python has some.
const misplaced = (text) =>
    text.startsWith('...')
        ? ELLIPSIS
        : text.startsWith('**')
          ? `\`${text}\` takes the rest of a row by key, last inside the braces that unpack it: \`{id, ${text}}\``
          : `starred assignment target must be in a list or tuple: \`[first, ${text}]\``;

// `[first, *others, last]`: a row unpacked by position around a starred name,
// which Python's unpacking does and JavaScript's cannot, its rest being last or
// nowhere, and an array. So the brackets become one name, the row, and the
// targets one `{@const}` reading `__brycomp_unpack(row, before, after)`: the engine's
// own unpacking of a starred target, the starred name a list, and its errors
// for a row too short or not iterable. An array of JavaScript's is taken apart
// in JavaScript, as a row without a star is, absent where it ends.
function unpackStarred(parts, call, names, tuple, unpack) {
    const alias = unpack.alias();
    const before = names.length;
    const elements = parts.filter((one) => one.trim() !== '');
    const starred = elements.filter((one) => one.trim().startsWith('*'));
    const at = elements.findIndex((one) => one.trim().startsWith('*'));
    const rest = elements[at].trim().slice(1).trim();

    const double = starred.find((one) => one.trim().startsWith('**'));

    if (double !== undefined) {
        const name = double.trim().slice(2).trim();

        unpack.refuse(`\`**${name}\` takes the rest of a row by key; by position the rest is \`*${name}\``);
    }
    if (starred.length > 1) unpack.refuse('multiple starred expressions in assignment');
    if (atTopLevel(rest, (i) => rest[i] === '=') !== -1) unpack.refuse(`a rest takes no default: \`*${rest}\``);

    unpack.aliases.push(alias);

    // The slot is taken before the targets are walked, since a pattern there
    // reads the value this one binds.
    const slot = unpack.consts.length;
    unpack.consts.push(null);

    const targets = elements.map((one, i) => parameterPattern(i === at ? rest : one, call, names, tuple, unpack).trim());

    // An array of JavaScript's is taken apart in JavaScript, its elements kept as
    // they are and the rest a list, so that an absent one takes its default as
    // without the star; any other row by Python (`__brycomp_pybridge.starred`).
    const after = elements.length - at - 1;

    // Each name before or after the star is read again where it is read
    // (`starredRead`, `unpacked`), the rest being a list of its own.
    unpack.consts[slot] = {
        target: `[${targets.join(', ')}]`,
        js: `__brycomp_pybridge.starred(${alias}, ${at}, ${after}, () => ${call(`${CALLS.unpack}(${alias}, ${at}, ${after})`, '', '', 'python')})`,
        once: true,
        live: targets.flatMap((name, i) =>
            i !== at && DECLARED_NAME.test(name)
                ? [{ name, read: `__brycomp_pybridge.starredRead(${alias}, ${at}, ${after}, ${i}, () => ${name})` }]
                : []
        )
    };

    for (const one of names.slice(before)) unpack.bound.add(one);

    return alias;
}

// `{id, name}` in a pattern: a row unpacked by key, which is the dialect's
// shorter spelling of `{row.id}` and `{row.name}`, so each key is read by the
// dot's rule. Svelte destructures a JavaScript object, which finds the keys of
// a dict and nothing else: an instance keeps its attributes under a symbol and
// came out empty, and a misspelt key was `undefined`, which renders as nothing
// where the dot raises the AttributeError.
//
// So the braces become one name, the row, and every key a `{@const}` of the
// block reading `__brycomp_getattr(row, key)`. A default is read only when the key is
// missing, as Svelte reads it on `undefined`; a key may be computed,
// `{[field.upper()]: value}`; the target may be a pattern itself; and
// `**rest` is the dict of the keys not named, as it is in a `match`, a name and
// last.
function unpackByKey(inside, call, names, tuple, unpack) {
    const alias = unpack.alias();
    const before = names.length;
    const keys = [];
    const entries = arguments_(inside)
        .map((one) => one.trim())
        .filter((one) => one !== '');

    unpack.aliases.push(alias);

    for (const [index, text] of entries.entries()) {
        if (text.startsWith('**')) {
            const target = text.slice(2).trim();

            if (!new RegExp(`^${NAME}$`, 'u').test(target)) {
                unpack.refuse(`\`**\` takes a name, the dict of the keys not named: \`**rest\`, not \`${text}\``);
            }
            if (index !== entries.length - 1) {
                unpack.refuse(`\`${text}\` stands last, as in a mapping pattern: \`{id, ${text}}\``);
            }

            unpack.consts.push({
                target,
                read: `${CALLS.rest}(${alias}, (${keys.map((one) => `${one}, `).join('')}))`,
                source: '',
                lazy: false,
                once: true
            });
            names.push(...identifiers(target));
            continue;
        }

        if (text.startsWith('*')) {
            unpack.refuse(`\`${text}\` takes the rest of a row by position; by key the rest is \`*${text}\``);
        }

        // `id`, `id=0`, `id: target` or `id: target=0`: the default belongs to
        // the target, and a computed key holds an expression of its own. The
        // colon that renames stands before the default, the default being an
        // expression of its own too: in `cb=lambda x: x + 1`, the lambda's.
        const defaultAt = atTopLevel(text, (i) => text[i] === '=');
        const naming = defaultAt === -1 ? text : text.slice(0, defaultAt);
        const colon = atTopLevel(naming, (i) => naming[i] === ':');
        const value = colon === -1 ? text : text.slice(colon + 1);
        const equals = atTopLevel(value, (i) => value[i] === '=');
        const target = equals === -1 ? value : value.slice(0, equals);
        const fallback = equals === -1 ? null : value.slice(equals + 1).trim();
        const key = colon === -1 ? target.trim() : text.slice(0, colon).trim();
        const computed = key.startsWith('[') && closingPair(key, 0) === key.length - 1;

        // A computed key is evaluated once, into a name of its own beside the
        // row's, and that value is both the key the field is read by and the
        // one `**rest` leaves out: evaluated twice, a key that answers
        // otherwise the second time read one field and left out another.
        const held = computed ? unpack.alias() : null;

        if (computed) {
            unpack.aliases.push(held);
            unpack.bound.add(held);
            unpack.consts.push({ target: held, read: `(${key.slice(1, -1)})`, source: key.slice(1, -1), lazy: false, once: true });
        }

        // A key written bare is a name, which Python reads normalized: `ﬁeld` is
        // `field`, as in `row.ﬁeld`. Any other is a literal, which Python reads
        // as it is written, `r"name"` and `"na" "me"` being `"name"`: told by
        // its opening quote, a string with a prefix was a name, `'r"name"'`.
        const named = computed ? held : DECLARED_NAME.test(key) ? JSON.stringify(pythonName(key)) : key;

        keys.push(named);

        // The slot is taken before the target is walked, since a pattern there
        // reads the value this one binds.
        const slot = unpack.consts.length;

        unpack.consts.push(null);
        const walked = parameterPattern(target, call, names, tuple, unpack).trim();

        // A row unpacked by position under the key is held, as an element of
        // one is (`unpackPositional`): the row it is taken apart from is read
        // by its name.
        unpack.consts[slot] = {
            target: walked,
            read: `${CALLS.getattr}(${alias}, ${named}${fallback === null ? '' : `, lambda: (${fallback})`})`,
            source: fallback ?? (computed ? key.slice(1, -1) : ''),
            lazy: fallback !== null,
            ...(unpack.rows.has(walked) ? { once: true } : {})
        };
    }

    for (const one of names.slice(before)) unpack.bound.add(one);

    return alias;
}

// The declarations a declaration list unpacks into, compiled once every name
// of the block is in scope. A default goes through `lazy`, so a later key it
// reads is read only when the default is taken; one an element waited for is
// taken where its alias is `undefined` (`parameterPattern`).
//
// Each a derived the markup declares, `{const x = $derived(…)}`, which Svelte
// reads when it is read, and never `{@const}`, the syntax Svelte calls legacy
// and reads ahead in development: a component whose author wrote none would
// stop compiling the day Svelte drops it.
const derivedTag = (target, expression) => `{const ${target} = $derived(${expression})}`;

// What one name a pattern unpacks holds, as JavaScript reads it: its `read`,
// or, for a default that waits for the row, the alias where it is not absent
// and the default where it is, as JavaScript takes a default (`orDefault`).
// The one reading for the block (`unpacked`) and for its key (`eachKey`). An
// element of a row unpacked by position is read in JavaScript, off the row
// taken apart (`unpackPositional`).
const entryValue = ({ read, source, lazy, missing, fallback, js, reaches }, call, followed = true) =>
    js !== undefined
        ? fallback === undefined
            ? js
            : orDefault(js, initializing(reaches, call(fallback, '', undefined, 'lazy', [], followed)))
        : missing === undefined
          ? call(read, '', source, lazy ? 'lazy' : 'python', [], followed)
          : orDefault(missing, call(fallback, '', undefined, 'lazy', [], followed));

// A default as JavaScript takes one, where what it stands for is `undefined`,
// or None, which is `undefined` at every door (`__brycomp_pybridge.absent`): a row
// holding None showed `5:` where Svelte's holding `undefined` showed `5:5`.
// What it stands for is read once: an element Svelte reads again at each read,
// or one held behind a getter, was read twice where it was there, and a getter
// that counts answered twice.
const orDefault = (read, fallback) => `((__brycomp_given) => (__brycomp_pybridge.absent(__brycomp_given) ? ${fallback} : __brycomp_given))(${read})`;

// **A default reads a name an element after it binds as JavaScript does**:
// raising while the default is taken, the name not bound yet, `ahead` in
// `[one=ahead, ahead]`; and reading the name once it is bound, a function the
// default made called later, `[saved=lambda: later, later=7]` giving `7`. So
// each taking of the default makes a token of its own (`initializing`), and the
// name it reaches ahead is read through that token (`notYetBound`), its late
// read what reads the name once it is bound (`unpackPositional`). As an entry
// of its own, the default read the script's `ahead`; raising at every read, a
// function it made raised for ever; and under one token for every row, the
// default of a second row raised in a function the first one made.
const notYetBound = (name, read) => `__brycomp_pybridge.ahead(__brycomp_token, ${JSON.stringify(name)}, () => ${read})`;

const initializing = (reaches = [], fallback) =>
    reaches.length === 0
        ? fallback
        : `((__brycomp_token) => __brycomp_pybridge.initializing(__brycomp_token, () => ${fallback}))(__brycomp_pybridge.token())`;

// **A field read by key with no default is read again at each read**, where
// the block reads it, as Svelte reads a field it destructures in an `{#each}`
// or a snippet: held in a derived, it kept its first value until what the read
// followed changed, and the field of a JavaScript object a library changes in
// place, and then asks the view to render again, stayed what it was. So such
// a name declares nothing, and its read goes to `again`, the block's rereads,
// one for a read that follows the row and one for the key's, which does not.
// What stays a derived is what Svelte holds too, a default, and what reads no
// field: a computed key, evaluated once; `**rest`, a dict of its own; and a
// starred row, a list of its own. An `{#await}` holds them all, as Svelte does.
const rereadable = ({ target, missing, lazy, once }) =>
    missing === undefined && !lazy && !once && DECLARED_NAME.test(target);

const unpacked = (unpack, call, again = null) =>
    unpack.consts
        .map((one) => {
            // A name an element after this default binds, and that the default
            // reads, is read through the default's token while the default is
            // compiled (`notYetBound`), and as it was once it is.
            const reaches = again === null ? [] : (one.reaches ?? []);
            const before = reaches.map(({ name }) => [name, again.get(name)]);

            if (again !== null) for (const { name, read } of one.live ?? []) again.set(name, read);

            for (const { name, read } of reaches) again.set(name, notYetBound(name, read));

            if (again === null || !rereadable(one)) {
                const tag = derivedTag(one.target, entryValue(one, call));

                for (const [name, was] of before) {
                    if (was === undefined) again.delete(name);
                    else again.set(name, was);
                }
                return tag;
            }

            // Compiled where it is declared, as the derived it was, so that what
            // it reports points at the pattern; the key's, in the block's head
            // too, when the key asks for it.
            const followed = entryValue(one, call);
            let unfollowed = null;

            again.set(one.target, (follows) => (follows ? followed : (unfollowed ??= entryValue(one, call, false))));
            return '';
        })
        .join('');

// The names a declaration binds, read without compiling anything.
//
// **Two passes, because a default reads the names beside it.** In Svelte,
// `(j, k = j)` gives `k` the `j` of the same list, `[a, b = a]` the same in an
// `{#each}`, and a default that reaches a name declared *after* it throws
// `Cannot access 'h' before initialization`, JavaScript's own rule, which our
// output inherits since a compiled default reads the binding Svelte emitted. So
// every name goes into the scope first and the expressions are compiled second:
// in one pass, `{#each rows as [first, second=first]}` would read a module's
// `first` instead of the row's.
const boundBy = (parts, tuple, unpack) => {
    const names = [];

    for (const part of parts) parameterPattern(part, () => '', names, tuple, unpack);

    return names;
};

// The names of a declaration list whose read runs code (`computing`): those of
// every part that is not a bare name, a pattern, which a `{@const}` reads a key
// or an attribute for, or a parameter holding a default.
const unpacking = (parts, tuple, refuse) =>
    boundBy(
        parts.filter((part) => !DECLARED_NAME.test(part.trim())),
        tuple,
        unpacker(refuse)
    );

// A comma list of patterns that a block declares: its names go to `declare`,
// which opens the block's scope, with the aliases of the rows it unpacks by key
// beside them and the names whose read runs code (`unpacking`), and the list
// comes back with every expression in it compiled inside that scope. Every
// construct that binds names in the markup goes through here: a snippet's
// parameters, an `{#each}` target, and the value an `{#await}` hands to `then`
// or `catch`. `consts` is what the block opens with. `refuse` throws a refusal
// at the block.
const destructured = (text, declare, call, tuple, refuse, again = null) => {
    const parts = arguments_(text.trim());
    const first = unpacker(refuse);

    declare(boundBy(parts, tuple, first), first.aliases, unpacking(parts, tuple, refuse), again);

    const unpack = unpacker(refuse);
    const pattern = parts.map((part) => parameterPattern(part, call, [], tuple, unpack)).join(',');

    return { pattern, unpack, consts: unpacked(unpack, call, again) };
};

// `{#snippet row(one, value=True)}` read apart: the names go to `declare`,
// which opens the block's scope, and what comes back is the declaration
// rewritten with each default compiled as the Python expression it is. The
// split is at top level, so a comma or an `=` inside a string or a call belongs
// to the default and not to the list.
//
// **The snippet takes its arguments apart itself, once it has said it is
// Python's.** Svelte is handed one plain parameter per position
// (`SNIPPET_ARGUMENT`); the snippet's first act is its announcement (`frame`),
// and only then is each position read into what the author wrote, a name, a
// pattern or a default, by one `{@const}` each (`__brycomp_pybridge.param`). Left to
// Svelte, a pattern and a default were read before the announcement, which is
// how a Python child rendering a Python parent's snippet knows to hand it
// Python values: in development Svelte reads them at once to check them, and a
// server hands values rather than reads, so they had crossed already. A server
// keeps what it was handed before crossing, which the announcement takes back.
//
// `identity` is the snippet itself under a name of the compiler's, read
// outside it, where a parameter of its name has not hidden it: a default or a
// pattern is a `{const}` of the snippet's scope, and `row(row="ok")` announced
// a `row` that was not initialized yet.
function snippetParameters(trimmed, declare, call, refuse, frame, identity = null) {
    const open = trimmed.indexOf('(');
    const head = open === -1 ? trimmed : trimmed.slice(0, open);
    const close = open === -1 ? -1 : closingPair(trimmed, open);

    // Named as Python names it, `ﬁeld` being `field`, the spelling every
    // `{@render}` of it is given too.
    const name = pythonName(head.replace(/^#snippet\s*/, '').trim());

    // No parameter list, or one Svelte will refuse in its own words: nothing is
    // declared.
    if (close === -1) {
        declare([], []);

        return `${trimmed.replace(/^#snippet\s*/, '')}}`;
    }

    const parts = arguments_(trimmed.slice(open + 1, close));
    const first = unpacker(refuse);

    // A position with nothing in it, but after a trailing comma, is refused,
    // as Python and Svelte refuse it: dropped, `row(first,,second)` compiled
    // and handed `second` what the second position was given.
    if (parts.some((part, at) => part.trim() === '' && at < parts.length - 1)) {
        refuse('empty parameter position in snippet definition');
    }

    // A name the list binds twice, as Python reads names, is refused, as
    // Python refuses it and Svelte does in JavaScript: once each position is a
    // name of the compiler's, Svelte saw no clash, and one of the two values
    // was taken silently, not always the same.
    const taken = new Set();

    for (const one of boundBy(parts, false, unpacker(refuse))) {
        const named = pythonName(one);

        if (taken.has(named)) refuse(`duplicate argument '${named}' in snippet definition`);
        taken.add(named);
    }

    // A bare parameter, a name with no default, declares nothing of its own:
    // each read of it reads the argument again (`__brycomp_pybridge.param`), as Svelte
    // reads its own parameter at each read. Held in a derived, it kept the
    // first value until what that read changed, and `{@render
    // card(source.value)}` showed a value `source` had left.
    const bare = (part) => atTopLevel(part, (i) => part[i] === '=') === -1 && DECLARED_NAME.test(part.trim());
    const rereads = new Map(
        parts.flatMap((part, at) =>
            bare(part) ? [[part.trim(), `__brycomp_pybridge.param(${SNIPPET_ARGUMENT}${at}, ${frame}, ${at})`]] : []
        )
    );

    declare(boundBy(parts, false, first), first.aliases, unpacking(parts, false, refuse), rereads);

    const unpack = unpacker(refuse);
    const given = [];
    const reads = [];

    // **Each position read and unpacked before the next**, as JavaScript reads
    // a parameter list: a default reads the names the parameters before it
    // bound, `({first}, second=first)` the `first` of the row before it, which
    // a row unpacked after every read had not bound yet.
    parts.forEach((part, at) => {
        // What follows a trailing comma, `(a, b,)`: no parameter.
        if (part.trim() === '') return;

        const argument = `${SNIPPET_ARGUMENT}${at}`;
        const equals = atTopLevel(part, (i) => part[i] === '=');
        const from = unpack.consts.length;
        const target = parameterPattern(equals === -1 ? part : part.slice(0, equals), call, [], false, unpack).trim();
        const fallback = equals === -1 ? '' : `, () => ${call(part.slice(equals + 1), '', undefined, 'lazy')}`;

        given.push(argument);

        if (bare(part)) return;

        // A default or a pattern is a derived of its own (`derivedTag`), which
        // nothing reads ahead: Svelte reads a `{@const}` as soon as it is
        // declared, in development, and the `{@render}` argument then ran where
        // its snippet's branch did not read it.
        const row = `__brycomp_pybridge.param(${argument}, ${frame}, ${at}${fallback})`;

        // But a row taken apart by key with no default of its own is read
        // again at each read of a field, as Svelte reads its parameter: held,
        // the fields read the object the argument held first, and a row whose
        // object was replaced in place showed the old one's.
        const keyed = equals === -1 && part.trim().startsWith('{');

        if (keyed) rereads.set(target, row);

        const consts = unpacked({ consts: unpack.consts.slice(from) }, call, rereads);

        reads.push(keyed ? consts : derivedTag(target, row) + consts);
    });

    return (
        `${name}(${given.join(', ')})${trimmed.slice(close + 1)}}` +
        `{let ${frame} = __brycomp_pybridge.pythonSnippet(${identity ?? name})}${reads.join('')}`
    );
}

// The key that trails an `{#each}` target: `[target, key]`, or null when the line
// carries none.
//
// A key is an expression, so it holds parentheses of its own: a call, a builtin,
// a tuple, which is how Python writes a composite key.
//
// So the group is found by balance rather than by content, ignoring parentheses
// inside a string, as `atomic` reads one: a triple-quoted string holding a lone
// quote, and an f-string whose field reuses its quote, `f"{"("}{row.id}"`. Forward,
// not backwards: only a forward scan can tell an escaped quote from a real one.
function trailingKey(text) {
    let depth = 0;
    let opens = -1;

    for (let i = 0; i < text.length; i++) {
        const skip = atomic(text, i);

        if (skip > 0) {
            i += skip - 1;
            continue;
        }

        const c = text[i];

        if (c === '(') {
            if (depth === 0) opens = i;
            depth++;
        } else if (c === ')') {
            // Unbalanced: not something to guess at, and Svelte will report it.
            if (--depth < 0) return null;
            if (depth > 0) continue;

            // Only a group with nothing after it is the key. Anything trailing it
            // means the parentheses belonged to the target instead.
            if (text.slice(i + 1).trim()) continue;

            // And the part before has to be non-empty, or `as (statut, combien)`
            // (a tuple target) would read as a key with no target at all.
            return text.slice(0, opens).trim() ? [text.slice(0, opens), text.slice(opens + 1, i)] : null;
        }
    }

    return null;
}

// `loop` is what the walk asks of the block: `rows()`, the name of what it
// walks, `index(keyed)`, the name to give the iteration's index when the author
// wrote none and a key or a `bind:group` needs one, and for `bind:group`
// `noted(index, from)`, told the index the block has and the names its
// iterable reads.
//
// **The block walks what a name declared beside it hands over**, `{const
// __brycomp_rows_… = __brycomp_collection(…)}`, and not its iterable: the iterable is Python,
// and reads each name it mentions with everything under it, so a change inside
// one row ran the block again over every row. The walk tells the block only
// when the rows are no longer the same (`__brycomp_pybridge.walk`), and the block runs
// again on a change of the list itself, as Svelte's does.
function eachBlock(trimmed, declare, call, refuse, loop) {
    const head = trimmed.match(/^#each\s+([\s\S]+)$/);

    if (!head) return `{${trimmed}}`;

    // **The separator at the top level, not the first one written**, so
    // `{#each ["a as b"] as item}` does not split inside the string.
    //
    // `atTopLevel` is the mechanism the `await` block already uses for its own
    // `then` and `catch`, three hundred lines down: it skips what `atomic`
    // calls a token, so a separator inside a string or a call is not one.
    const body = head[1];
    const at = atTopLevel(body, (i) => /^\s+as\s+/.test(body.slice(i)));

    // The loop as a group finds it (`iterations`), in both forms, with `as` and
    // without: what its iterable reads, and the author's index held under the
    // walk's name where the block declares it, as Svelte declares the author's
    // from its own, since an inner block may declare the same name. Noted in
    // one form alone, `{#each slots, outer}` was no loop to a group inside it,
    // and two of its rows were one group.
    const grouped = (iterable, written) => {
        loop.noted(freeNames(iterable));

        const held = written === null ? null : loop.index(false);

        return held === null ? '' : `{@const ${held} = ${written}}`;
    };

    // No `as`: no row is named. Compiled before the scope opens, like the
    // iterable below. Svelte's index may still follow, `{#each items, i}`,
    // read as Svelte's parser reads it: what follows the first comma at the
    // top level is the index, a name. Read as a tuple to walk, it raised
    // `NameError` at mount, and `{#each xs, 1}`, which Svelte refuses, walked
    // `(xs, 1)` in silence.
    if (at === -1) {
        let comma = -1;

        atTopLevel(body, (i) => {
            if (body[i] === ',' && comma === -1) comma = i;
        });

        // The index may carry a key, `{#each items, i (i)}`, which Svelte
        // takes when it is the index itself, the block indexed as without one,
        // and refuses otherwise: a key needs a row. Read as part of the index,
        // it made the whole a tuple to walk, `i (i)` a call.
        const after = comma === -1 ? '' : body.slice(comma + 1).trim();
        const keyed = trailingKey(after);
        const index = keyed ? keyed[0].trim() : after;
        const indexed = comma !== -1 && body.slice(0, comma).trim() !== '';
        const walkedText = indexed ? body.slice(0, comma) : body;
        const $B = globalThis.__BRYTHON__;

        if (indexed && !DECLARED_NAME.test(index)) {
            refuse(
                `\`{#each ${body.trim()}}\` reads \`${after}\` as the block's index, which is a name, ` +
                    `as Svelte's parser has it (\`expected_identifier\`); a tuple to walk is written between ` +
                    `parentheses, \`{#each (${body.trim()})}\``
            );
        }

        if (indexed && keyed) {
            const key = targetTree(`(${keyed[1]}\n)`);

            if (!(key instanceof $B.ast.Name && key.id === pythonName(index))) {
                refuse(
                    `\`{#each ${walkedText.trim()}, ${index} (${keyed[1].trim()})}\` keys a block that names no row, ` +
                        `which Svelte refuses (\`each_key_without_as\`); name the row, ` +
                        `\`{#each ${walkedText.trim()} as row, ${index} (${keyed[1].trim()})}\``
                );
            }
        }

        // Python's order, `{#each x in xs}`, tested membership and walked a
        // boolean, which raised `NameError` for `x` at mount.
        const test = targetTree(`(${walkedText}\n)`);

        if (test instanceof $B.ast.Compare && test.ops.length === 1 && test.ops[0] instanceof $B.ast.In) {
            const at = atTopLevel(walkedText, (i) => /^\s+in\s+/.test(walkedText.slice(i)));

            if (at !== -1) {
                const [row, rows] = [walkedText.slice(0, at).trim(), walkedText.slice(at).replace(/^\s+in\s+/, '').trim()];

                refuse(`\`{#each ${row} in ${rows}}\` is Python's \`for\` order; Svelte's block is written \`{#each ${rows} as ${row}}\``);
            }
        }

        const iterable = call(walkedText, CALLS.seq, undefined, 'python');

        declare(indexed ? [index] : []);
        return (
            `${walked(loop.rows(), iterable, null)}{#each ${loop.rows()}()${indexed ? `, ${index}` : ''}}` +
            grouped(walkedText, indexed ? index : null)
        );
    }

    const named = body.slice(at).replace(/^\s+as\s+/, '');
    const keyed = trailingKey(named);

    // **A target destructures, and a destructuring holds expressions**, as a
    // snippet's parameter list does, and one walk answers for both: in
    // `{#each rows as [value=True]}` the default is Python and `True` is no name
    // of the block.
    //
    // Split at the top level first, because the target is a comma list of its
    // own (`as (a, b), i` is a pattern and then Svelte's index), and each
    // entry is a pattern in its own right.
    //
    // **Three scopes, in three steps, and the order is the whole rule.** The
    // iterable is evaluated where the loop is written, so it is compiled before
    // the block's names exist: `{#each rows as rows}` reads the outer list. The
    // target's own names then open the scope, every one of them, the index
    // included, which is what `[a, b = a]` and `[f = i], i` need and what
    // `[g = h, h]` needs in order to throw where JavaScript throws. Only then
    // are the defaults compiled, and the key last, since it is evaluated inside
    // the block on each row.
    // Kept Python: Svelte only walks it, and every row goes back to Python
    // expressions. Converted, it would be a fresh list each render, its floats
    // numbers, and a row would have no identity left to key by.
    const iterable = call(body.slice(0, at), CALLS.seq, undefined, 'python');
    const target = keyed ? keyed[0] : named;
    const { pattern, unpack, consts } = destructured(target, declare, call, true, refuse, new Map());

    // Svelte's index is the second of two, `as row, at`; one the author did
    // not write is added when a group needs it, or a key, under the walk's
    // name.
    const parts = arguments_(target.trim());
    const written = parts.length === 2 ? parts[1].trim() : null;
    const index = written ?? loop.index(keyed !== null);
    const declared = written === null && index !== null ? `${pattern}, ${index}` : pattern;
    const key = keyed ? eachKey(keyed[1], unpack, call) : null;

    // The key twice: as Svelte reads it, in the block, noted at its row's
    // place, and as the walk reads it again for a row that changed
    // (`__brycomp_pybridge.walk`), in a function taking what Svelte's takes, the row
    // and its index.
    return (
        walked(loop.rows(), iterable, key === null ? null : `(${declared}) => ${key}`) +
        `{#each ${loop.rows()}() as ${declared}` +
        (key === null ? '' : ` (${loop.rows()}.noted(${index}, ${key}))`) +
        `}${consts}${grouped(body.slice(0, at), written)}`
    );
}

const walked = (rows, iterable, key) =>
    `{const ${rows} = ${CALLS.collection}(() => ${iterable}${key === null ? '' : `, ${key}`})}`;

// The key of an `{#each}` is computed outside the block, from the pattern's own
// names, and a name unpacked by key or around a star is a derived of the block.
// So such a name is bound again for the key, as the block binds it
// (`entryValue`), and is not handed in from a scope the key does not see. A
// comprehension over the row bound it in Python, and lost the default that
// waits for the row: it holds no `read`, and the key's Python held the word
// `undefined`.
//
// **The rows are handed in unfollowed.** Svelte computes every key at each run
// of the block, inside it, so what a key reads, the block reads: a row followed
// there made a change anywhere in any row run the block again over all of them,
// where Svelte's key reads the one field it names. A name the key reads is
// still the block's, as in Svelte, and a key a change in its row moves is told
// by what the block walks.
//
// A field read again at each read (`rereadable`) needs no binding: the key
// reads it where it reads it, as the block does.
//
// **And only what the key reads**, the names it mentions and what those read
// in their turn: a key of the index alone, `(at)`, took the row apart all the
// same, and a generator it took apart was spent before its block read it,
// `not enough values to unpack`.
//
// What those read is gathered until nothing more is: a function a default
// makes reads a name an element *after* it binds, `[saved=lambda: later,
// later=7] (keyfn(saved()))`, so one walk back from the key passed `later`
// before `saved` named it, and the key's `saved()` read no `later`, or the
// component's own. The entries are bound in the order they are written.
const IDENTIFIER = /[\p{XID_Start}_$][\p{XID_Continue}$]*/gu;

function eachKey(key, unpack, call) {
    const keyed = call(key, CALLS.key, key, '', [], false);
    const needed = new Set(freeNames(key).map(pythonName));
    const kept = new Set();
    let grew = true;

    while (grew) {
        grew = false;

        for (const one of unpack.consts) {
            if (kept.has(one) || !(one.target.match(IDENTIFIER) ?? []).some((name) => needed.has(pythonName(name)))) continue;

            kept.add(one);
            grew = true;
            for (const text of [one.read, one.js, one.missing, one.fallback]) {
                for (const name of text?.match(IDENTIFIER) ?? []) needed.add(pythonName(name));
            }
        }
    }

    const held = unpack.consts.filter((one) => kept.has(one) && !rereadable(one));

    if (held.length === 0) return keyed;

    const bound = held.map((one) => `const ${one.target} = ${entryValue(one, call, false)};`).join(' ');

    return `(() => { ${bound} return ${keyed}; })()`;
}

// What Svelte's template language holds, named here so that anything else stops
// rather than crosses: a construct nobody listed would otherwise carry its
// expression as JavaScript inside a component that promises Python.
const BLOCKS = ['if', 'each', 'key', 'await', 'snippet'];
const CLAUSES = ['else', 'then', 'catch'];
// `{@…}` is read in two positions and the two sets do not overlap: Svelte places
// `{@attach}` inside a tag and the other three outside one. One shared list made
// every refusal name the very word the author had just written: `{@html x}` in
// a tag was refused by a sentence listing `html` among the tags it knows.
const TAGS = ['html', 'render', 'debug'];
const ATTACHMENTS = ['attach'];

// **A keyword and what follows it are parted by whitespace, not by a space.**
//
// In Svelte's own compiler, over every block, clause and tag it has, a tab and a
// newline part them exactly as a space does, and only an *absent* separator is
// refused. A condition wrapped over two lines is ordinary markup, and
// `prettier-plugin-svelte` writes one for a long `{#if}`. Asked once here, for
// every gate.
//
// The keyword is a whole word, so `{@debugger}` is not `{@debug}` with a
// suffix, and the text after it is handed on unread: every branch below trims
// its own expression, and a leading tab is whitespace to Python too.
const SEPARATED = /^([A-Za-z]+)(\s[\s\S]*)?$/;

const keyword = (trimmed, sigil) => {
    if (!trimmed.startsWith(sigil)) return null;

    const found = trimmed.slice(sigil.length).match(SEPARATED);

    return found === null ? null : { name: found[1], rest: found[2] ?? '' };
};

// `{x = 2}` and `{y => x + 5}`: a name declared in the markup, with the two
// signs the script already uses and no third one invented.
//
// Svelte spells these `{let x = …}` and `{const y = $derived(…)}`, which are
// JavaScript keywords in a Python file. We keep our own, and the rule stays the
// one sentence it has always been: **a rune lives at the top level of the
// script, and in the markup**, the two places the compiler reads a
// declaration.
//
// `=` makes state here for the same reason it does at module level: there is no
// way to assign without it. The analogy with `x = 2` inside a `def`, which is an
// ordinary local, does not hold: the markup is not a Python scope, so there is
// no Python rule to inherit.
//
// And the powerful form costs nothing when nobody uses the power: in Svelte
// 5.56.9, a `$state.raw` that nothing writes to compiles to a bare binding,
// exactly as a `const` would. Svelte upgrades it to a signal only when a `bind:`
// writes to it.
//
// `$state.raw` and never `$state`: the latter deep-proxies, and a Brython object
// behind a JavaScript proxy fails its own type checks.
const DECLARED_NAME = new RegExp(`^${NAME}$`, 'u');

// The name a target is, when it is one.
const bareName = (expr) => {
    const node = targetTree(expr);

    return node instanceof globalThis.__BRYTHON__.ast.Name ? node.id : null;
};

// What makes two targets one group whatever their spelling: the tree, positions
// left out, a constant by its class and its `repr`. Svelte's own key
// (`extract_all_identifiers_from_expression`) is the target's identifiers and
// literals as written, a literal by its value, and no key semantics: `a[1]` and
// `a["1"]` are two groups there, where JavaScript reads one property. So are
// `bag[1]`, `bag[1.0]` and `bag[True]` here, three literals, where a dict reads
// one entry. Keyed by how a receiver compares its keys, which only the running
// receiver says, each rule had a next case it missed.
const targetKey = (expr) => {
    const $B = globalThis.__BRYTHON__;
    const key = (node) => {
        if (Array.isArray(node)) return `[${node.map(key).join(',')}]`;
        if (node === null || typeof node !== 'object') return JSON.stringify(node ?? null);
        if (node instanceof $B.ast.Constant) return `Constant(${$B.class_name(node.value)}:${$B.builtins.repr(node.value)})`;

        return `${node.constructor.$name}(${node.constructor._fields.map((field) => key(node[field])).join(',')})`;
    };
    const node = targetTree(expr);

    return node === null ? expr.trim() : key(node);
};

// The compiler's own prefix, Brycomp's `COMPILER_PREFIX`, `__brycomp_`, refused
// in the markup as in the script: the markup half declares names too. A
// declaration spelled like one of the functions this pass appends emitted
// `{let X = $state.raw(X())}`, where the name the author declared shadows the
// very function that produces its value, and a block alias of that spelling put
// the same collision one scope down. Svelte accepts both, so nothing was said.
//
// The spellings are not written out here: `tests/generated-names.test.js` reads
// every `__brycomp_name` this file holds, prose included, and asks the compiler to
// define it.

// What Python's scopes refuse of a handler's walruses on a name, in Python's
// words, one on a comprehension's own variable among them: rewritten into a
// write through the namespace (`walrus()`), Python never saw the walrus, and
// the click wrote the component's name. Asked of the handler as it compiles,
// each such write made the walrus it was again: the author's text holds a write
// to an attribute or a key, which is no Python, and asked of it, Python said
// nothing of the rest. That write is undone too, its receiver, key and value
// read where the author wrote them: the lambda `walrus()` hands the value to
// held a walrus of the receiver or the key in a scope of its own, which a
// comprehension's variable does not reach. Null where Python takes it, or where
// the text is no Python, which the compile tells.
function pythonRefusal(rewritten) {
    const $B = globalThis.__BRYTHON__;
    const ast = $B.ast;
    let tree;

    try {
        tree = $B._PyPegen.run_parser(new $B.Parser(`(${rewritten}\n)\n`, '<handler>', 'file'));
    } catch {
        return null;
    }

    const placed = (node, from) => Object.assign(node, { lineno: from.lineno, col_offset: from.col_offset, end_lineno: from.end_lineno, end_col_offset: from.end_col_offset });
    const seen = new WeakSet();
    const restore = (node) => {
        if (node === null || typeof node !== 'object' || node instanceof ast.Constant || seen.has(node)) return node;
        seen.add(node);
        if (Array.isArray(node)) return node.map(restore);
        for (const key of Object.keys(node)) {
            if (key !== 'parent' && !key.startsWith('$') && node[key] !== null && typeof node[key] === 'object') node[key] = restore(node[key]);
        }

        const [name, value] = node instanceof ast.Call && node.func instanceof ast.Name && node.func.id === CALLS.assign ? node.args : [];

        if (name instanceof ast.Constant) return placed(new ast.NamedExpr(placed(new ast.Name(name.value, new ast.Store()), name), value), node);

        // `(lambda __brycomp_given: __brycomp_setattr(receiver, key,
        // __brycomp_given))((value))`, as `__brycomp_setattr(receiver, key, value)`.
        const handed = node instanceof ast.Call && node.func instanceof ast.Lambda ? node.func : null;
        const write = handed?.body;
        const given = handed?.args.args.length === 1 && handed.args.args[0].arg === '__brycomp_given';
        const written = write instanceof ast.Call && write.func instanceof ast.Name && [CALLS.setattr, CALLS.setitem].includes(write.func.id);

        return given && written ? placed(new ast.Call(write.func, [write.args[0], write.args[1], node.args[0]], []), node) : node;
    };

    tree.body = restore(tree.body);

    try {
        symbolTable(tree, '<handler>');
    } catch (error) {
        return $B.$isinstance(error, $B.builtins.SyntaxError) ? String($B.$getattr(error, 'msg')) : null;
    }

    return null;
}

// The names `walrus()` writes for the plain form, read back so that a write
// aimed at a markup name can be refused rather than sent to the wrong scope:
// the first argument of each call to `__brycomp_assign`, off the tree of what it
// rewrote. Read off the text, `__brycomp_assign("row"` in a string, or at the end of a
// name, `record__brycomp_assign("row", row)`, was taken for a write, and a handler that
// wrote nothing was refused.
//
// Each with whether a lambda around the write has a parameter of that name,
// which `:=`, standing for `global`, may not write past, as Python refuses
// `global` for a parameter.
function assignedNames(rewritten) {
    const $B = globalThis.__BRYTHON__;
    const names = [];
    const visit = (node, params) => {
        if (Array.isArray(node)) return node.forEach((one) => visit(one, params));
        if (node === null || typeof node !== 'object' || !Array.isArray(node.constructor?._fields)) return;

        if (node instanceof $B.ast.Call && node.func instanceof $B.ast.Name && node.func.id === CALLS.assign) {
            const [first] = node.args;

            if (first instanceof $B.ast.Constant && typeof first.value === 'string') names.push({ name: first.value, parameter: params.has(first.value) });
        }
        // A lambda's defaults are read around it, its body with its parameters.
        if (node instanceof $B.ast.Lambda) {
            const { args } = node;
            const own = [...args.posonlyargs, ...args.args, ...args.kwonlyargs, args.vararg, args.kwarg].filter(Boolean).map((one) => one.arg);

            visit([args.defaults, args.kw_defaults], params);
            return visit(node.body, new Set([...params, ...own]));
        }
        node.constructor._fields.forEach((field) => visit(node[field], params));
    };

    visit(targetTree(`(${rewritten}\n)`), new Set());
    return names;
}

// The signs that end in `=` without being an assignment, plus the comparison.
const NOT_ASSIGNMENT = new Set(['=', '!', '<', '>', '+', '-', '*', '/', '%', '&', '|', '^', ':']);

function declaration(inner) {
    // The arrow first: `y => e` would otherwise be read as `y =` followed by a
    // stray `>`.
    const arrow = atTopLevel(inner, (i) => inner.startsWith('=>', i));

    if (arrow !== -1) {
        const name = inner.slice(0, arrow).trim();

        if (DECLARED_NAME.test(name)) {
            return { name, expression: inner.slice(arrow + 2), rune: 'derived' };
        }
    }

    const at = atTopLevel(
        inner,
        (i) => inner[i] === '=' && inner[i + 1] !== '=' && !NOT_ASSIGNMENT.has(inner[i - 1])
    );

    if (at !== -1) {
        const name = inner.slice(0, at).trim();

        if (DECLARED_NAME.test(name)) {
            return { name, expression: inner.slice(at + 1), rune: 'state' };
        }
    }

    return null;
}

// An argument a call names, `b=2`, and not a comparison, `b == 2`.
const KEYWORD_ARGUMENT = new RegExp(`^\\s*${NAME}\\s*=(?!=)`, 'u');

// An assignment that is no declaration of the template, `{a, b = 1, 2}`,
// `{a: int = 1}`, `{a = b = 1}`, `{a += 1}`: Python's statement, compiled as an
// expression, was refused in the words of a text nobody wrote, `(a, b = 1, 2)`.
// A declaration is one name and one expression. Read without the blanks
// around it, which Python takes for an indentation it refuses before it sees
// the assignment: `{ a += 1 }` had the old words.
function misdeclared(inner) {
    const $B = globalThis.__BRYTHON__;
    let one;

    try {
        const { body } = $B._PyPegen.run_parser(new $B.Parser(`${inner.trim()}\n`, '<template>', 'file'));

        one = body.length === 1 ? body[0] : null;
    } catch {
        return false;
    }

    if (one instanceof $B.ast.Assign) return one.targets.length !== 1 || !(one.targets[0] instanceof $B.ast.Name);

    return one instanceof $B.ast.AnnAssign || one instanceof $B.ast.AugAssign;
}

// JavaScript's declaration keywords, which Svelte 5 takes inside a block:
// `{const a = n}` is its own spelling of `{@const}`. Svelthon's answer is the
// template rune, `{a = n}`, so the keyword is a JavaScript word in a place that
// reads Python, and it is refused with the spelling that replaces it.
const DECLARATION_KEYWORD = new RegExp(`^(const|let|var)\\s+(${NAME})\\s*=\\s*(.+)$`, 'su');

// How Svelthon writes such a declaration, `const a = n` as `{a = n}`; one that
// compares, `const c == a`, declares nothing, and was told `{c = = a}`.
const declarationSpelled = (text) => {
    const match = DECLARATION_KEYWORD.exec(text);

    return match === null || match[3].startsWith('=') ? 'a declaration `{name = expression}`' : `it \`{${match[2]} = ${match[3]}}\``;
};

const declarationKeyword = (trimmed, at) =>
    new SyntaxError(
        `svelthon — \`{${trimmed}}\` declares with a JavaScript keyword${at}; ` +
            `Svelthon writes ${declarationSpelled(trimmed)}, ` +
            `and \`{name => expression}\` for one that follows what it reads. A ` +
            `construct left unhandled would cross as JavaScript, so it is refused ` +
            `rather than passed through.`
    );

// And one that takes a value apart, `{const {a, b} = row}` or `{@const [a] =
// pair}`, which Svelthon declares one name at a time: it was told a tag
// Svelthon does not know, or that its Python did not parse.
const DESTRUCTURING_KEYWORD = /^@?(const|let|var)\s+[[{][\s\S]*?[\]}]\s*=(?!=)/;

const destructuringKeyword = (trimmed, at) =>
    new SyntaxError(
        `svelthon — \`{${trimmed}}\` takes a value apart with ` +
            `${trimmed.startsWith('@') ? "Svelte's `{@const}`" : 'a JavaScript keyword'}${at}; ` +
            `a Svelthon declaration binds one name to one expression, \`{name = expression}\`, ` +
            `one for each name the pattern takes out, and \`{name => expression}\` for one ` +
            `that follows what it reads.`
    );

// Where a spread is written, and the three places it is not.
//
// A spread fills a tag's attributes, so it is an attribute of its own: `<div
// {**attrs}>`. Out in the body there is nothing for it to spread into, and
// attached to a name there is one attribute where it wants many. Svelte refuses
// that second spelling itself, `Unexpected token`, and the quoted third would
// reach Brython as `__brycomp_text(**attrs)` and come back as a syntax error about a
// comma, on a line the author never wrote.
//
// `**` cannot open a Python expression at all, so it is refused on sight. `...`
// can: it is Ellipsis, and `{...}`, `{... if x else y}` and `{...[0]}` are all
// expressions an author is entitled to write. Only `...` run straight into a
// name is a spread.
const SPREAD = (trimmed) => trimmed.startsWith('**') || /^\.\.\.[A-Za-z_$]/.test(trimmed);

const spreadOutOfPlace = (trimmed, at, named) => {
    const spread = trimmed.replace(/^(\*\*|\.\.\.)/, '').trim();

    return new SyntaxError(
        `svelthon — a spread fills a tag's attributes, so \`{**${spread}}\` is ` +
            `an attribute of its own${at}, as in \`<div {**${spread}}>\`. ` +
            (named
                ? `Written as the value of \`${named}\` there is one attribute where ` +
                  `it wants many.`
                : `Out here there is nothing for it to spread into.`) +
            (trimmed.startsWith('...')
                ? ` And \`...\` is Python's Ellipsis, not a spread, which is what ` +
                  `it keeps meaning everywhere an expression is read.`
                : '')
    );
};

const unknownTag = (trimmed, kind, known, at) =>
    new SyntaxError(
        `svelthon — \`{${trimmed}}\` is not a ${kind} Svelthon knows${at}; ` +
            `the ${kind}s are ${known.join(', ')}. A construct left unhandled would ` +
            `cross as JavaScript, so it is refused rather than passed through.`
    );

// What a block, or an `{:else if}`, opens on, said of one written with nothing
// there: `{#if }` was told it was not a block, and `{:else if }` reached Svelte
// as `Unexpected token`, at no line of the author's.
const OPENS_ON = {
    if: 'a condition, `{#if condition}`',
    each: 'the rows it walks, `{#each rows as row}`',
    key: 'the value it is keyed on, `{#key value}`',
    await: 'what it waits for, `{#await promise then value}`',
    snippet: 'a name, `{#snippet name()}`',
    'else if': 'a condition, `{:else if condition}`'
};

const emptyBlock = (written, name, at) =>
    new SyntaxError(`svelthon — \`{${written}}\` holds nothing${at}: it opens on ${OPENS_ON[name]}.`);

// Where a refusal happened, in the file the author is looking at, as every
// refusal of the compiler names one: `walk()` keeps `region` on every `{…}` it
// reads, and that is the place.
//
// `filename` and `start` go on the error object too, in Svelte's own shape, so
// vite-plugin-svelte and an editor can put the squiggle under the character
// rather than print a sentence.
//
// `starts` is where each line of the file starts (`lineStarts`), read once for
// the whole walk: a line counted on a copy of everything before each
// expression made the pass quadratic in its expressions.
function lineColumn(starts, offset) {
    let low = 0;
    let high = starts.length - 1;

    while (low < high) {
        const middle = (low + high + 1) >> 1;

        if (starts[middle] <= offset) low = middle;
        else high = middle - 1;
    }

    return { line: low + 1, column: offset - starts[low], character: offset };
}

const lineStarts = (content) => {
    const starts = [0];

    for (let at = content.indexOf('\n'); at !== -1; at = content.indexOf('\n', at + 1)) starts.push(at + 1);

    return starts;
};

// A snippet's name belongs to the scope that *encloses* the block, and to the
// whole of it: Svelte hoists the declaration, so `<Card {row} />` may be written
// above the `{#snippet row(x)}` it names. One left-to-right walk cannot know a
// name it has not reached yet, so the markup is walked twice: once with a
// throwaway collector, to record which scope each snippet name belongs to, then
// for real with every scope seeded.
//
// The parameters are the other half: `x` belongs *inside* the block, the name
// belongs outside it.
// `where` is `{ filename, content, offset }`, and it is what a refusal needs to
// name a position: `offset` is where `markup` starts in the file, and `content`
// is the whole of it. Optional, since the playground and the range scan below
// compile a fragment that belongs to no file.
export function pythonExpressions(markup, collect, onPython, where) {
    const named = new Map();

    // And what the first walk learns of each snippet's own scope, for the
    // announcement of the snippet, which reads it by its name there: the
    // names the markup declares in each scope, and the scope of each
    // snippet's body, by its number.
    named.locals = new Map();
    named.bodies = new Map();

    const indexed = new Set();

    walk(markup, () => '__brycomp_probe', undefined, new Map(), named, where, indexed);

    return walk(markup, collect, onPython, named, null, where, indexed);
}

// A tag's opening, read where the walk stands rather than on a copy of the rest
// of the markup. A name starts as an identifier does, `\p{ID_Start}`, which is
// what Svelte's component names allow: an ASCII letter left `<Étiquette>` no tag.
const TAG_OPEN = /<(\/?)\s*(\p{ID_Start}[\p{ID_Continue}$‌‍:.-]*)/uy;

// The scopes the markup declares names in, from the component's own to the
// block being read, and what a name an expression reads is in them. `seed` is
// what the first walk recorded in each scope, `indexed` where it asked for an
// index, and `refuseCompilerName` the refusal every declared name goes through.
function scopeChain(seed, indexed, refuseCompilerName) {
    // Scopes are numbered by the order they are opened in, which two walks of
    // the same markup agree on. The base scope, the component's own, is 0.
    let opened = 0;
    const ids = [0];

    // A scope is the list of the names it holds, carrying the snippets the
    // first walk recorded in it (`snippets`), which tells a snippet from a
    // name that shadows it, a parameter or an alias of the same spelling.
    const scopeOf = (snippets, names = []) => Object.assign([...snippets, ...names], { snippets: new Set(snippets) });
    const scopes = [scopeOf(seed.get(0) || [])];

    // Each scope's names by the name Python reads, the first declared spelling
    // of each, made when a lookup first needs them and again after the scope
    // changes: a lookup then normalizes the one name it is asked about.
    const keyed = [undefined];
    const keysOf = (scope) => {
        const keys = new Map();

        for (const one of scope) if (!keys.has(pythonName(one))) keys.set(pythonName(one), one);

        return keys;
    };

    // What opened each scope, an element's name or `null` for a block, so an
    // element closes where Svelte closes it: at the tag that closes it, which
    // closes too the elements whose closing tag was left out inside it, and at
    // a tag HTML closes it for (`CLOSED_BY`), a `<p>` at the `<div>` after it.
    const owners = [null];

    // The scopes of components' default slots hidden from what a named slot
    // of theirs renders, a function of its own: `{tag => "em"}` written in the
    // default slot is no name of `<button slot="tools">`, which reads the `tag`
    // around the component, as Svelte reads it. Each shown again where the
    // child that hid it closes (`unhides`, by the child's scope).
    const hidden = new Set();
    const unhides = new Map();

    // The `{#each}` blocks by scope: the index each iteration has, or `null`
    // while the first walk has not asked for one, and the names its iterable
    // reads.
    const loops = new Map();

    // `generated` are the pass's own names, the aliases of `unpackByKey`, which
    // the prefix rule does not apply to.
    const push = (names, generated = []) => {
        opened += 1;
        ids.push(opened);
        owners.push(null);
        scopes.push(scopeOf(seed.get(opened) || [], [...refuseCompilerName(names), ...generated]));
        keyed.push(undefined);
    };

    // The derived the scopes from `at` to the innermost declare (`memoRow`),
    // taken from them, innermost first, each with the head of its scope
    // (`opened`), where it is declared.
    const taken = (at) => {
        const held = [];

        for (let one = scopes.length - 1; one >= at; one--) {
            const text = (scopes[one].memos ?? []).join('');

            if (text !== '') held.push({ head: scopes[one].head, text });
            scopes[one].memos = [];
        }

        return held;
    };

    // Never below the base scope: unbalanced markup is Svelte's to refuse, and
    // popping past the bottom here would lose the snippet names it holds.
    const pop = () => {
        if (scopes.length > 1) {
            scopes.pop();
            const left = ids.pop();
            hidden.delete(unhides.get(left));
            unhides.delete(left);
            owners.pop();
            keyed.pop();
        }
    };

    const closeElement = (name) => {
        const at = closedAt(owners, name, null);

        if (at > 0) while (owners.length > at) pop();
    };

    // A clause of the open block: a new branch, numbered like a block so the
    // snippets the first walk recorded in it come back, and holding nothing of
    // the branch before it. Never the base scope, for the reason above.
    //
    // Two steps, because `{:else if}` reads its condition between them: where
    // the branch stands, after the previous branch has closed and before its
    // own snippets exist.
    const branch = () => {
        if (scopes.length > 1) {
            opened += 1;
            ids[ids.length - 1] = opened;
            scopes[scopes.length - 1] = scopeOf([]);
            keyed[keyed.length - 1] = undefined;
        }
    };

    const seeded = () => {
        if (scopes.length > 1) {
            const scope = scopes[scopes.length - 1];
            const snippets = seed.get(ids[ids.length - 1]) || [];

            scope.push(...snippets);
            for (const one of snippets) scope.snippets.add(one);
            keyed[keyed.length - 1] = undefined;
        }
    };

    // Names declared in the innermost scope: a branch's clause, a template
    // rune, the cell a group binds. `generated` as for `push`.
    const declare = (names, generated = []) => {
        scopes[scopes.length - 1]?.push(...refuseCompilerName(names), ...generated);
        keyed[keyed.length - 1] = undefined;
    };

    // The innermost scope's names that are a snippet's parameters, each one
    // whose read runs code (`computing`), and those that are read where they
    // are written, each by what reads its argument (`rereads`).
    const parameters = (names, rereads = new Map()) => {
        scopes[scopes.length - 1].parameters = new Set(names);
        rereading(rereads);
        computingIn(scopes[scopes.length - 1], names);
    };

    // The innermost scope's names read where they are written (`rereads`).
    const rereading = (rereads) => {
        scopes[scopes.length - 1].rereads = rereads;
    };

    // What reads `name` is, where it is read rather than declared, or null: a
    // snippet's bare parameter, or a field a pattern reads by key (`unpacked`),
    // read as a read that follows the row does or as a key does.
    const reread = (name, followed = true) => {
        const held = found(name);
        const again = held === null ? null : (scopes[held.at].rereads?.get(held.declared) ?? null);

        return typeof again === 'function' ? again(followed) : again;
    };

    // Whether `name` is a snippet's parameter, rather than a name an
    // `{#each}` unpacks.
    const parameter = (name) => {
        const held = found(name);

        return held !== null && scopes[held.at].parameters?.has(held.declared) === true;
    };

    // The innermost scope's names whose read may run code (`computing`).
    const computing = (names = []) => computingIn(scopes[scopes.length - 1], names);

    const costly = (name) => {
        const held = found(name);

        return held !== null && costlyIn(scopes[held.at], held.declared);
    };

    // The innermost scope holding `name`, and the spelling it was declared
    // under, what JavaScript knows the variable by. Null when no scope holds it.
    const found = (name) => {
        const key = pythonName(name);

        for (let at = scopes.length - 1; at >= 0; at--) {
            if (hidden.has(ids[at])) continue;

            const declared = (keyed[at] ??= keysOf(scopes[at])).get(key);

            if (declared !== undefined) return { at, declared };
        }

        return null;
    };

    // The names in scope, one per name as Python compares names, the innermost
    // hiding the outer ones: an inner `ﬁeld` hides an outer `field`, and is read
    // under the spelling it was declared with, what JavaScript knows it by.
    const inScope = () => {
        const visible = new Map();

        for (let at = scopes.length - 1; at >= 0; at--) {
            if (hidden.has(ids[at])) continue;

            for (const one of scopes[at]) {
                if (!visible.has(pythonName(one))) visible.set(pythonName(one), one);
            }
        }

        return [...visible.values()];
    };

    // A snippet's parameter is handed over by whoever renders the snippet, a
    // JavaScript component or this markup, converted or not: it is read as
    // every value coming into Python is (`__brycomp_pybridge.received`), so a callable
    // Python handed out is itself again. The innermost scope holding the name
    // says whether it is one.
    const received = (name, followed = true) => {
        const held = found(name);
        const read = reread(name, followed) ?? name;

        return held !== null && scopes[held.at].parameters?.has(held.declared) ? `${RECEIVED}(${read})` : read;
    };

    // The block names an expression actually reads, rather than every name in
    // scope: passed a tag-declared state the expression never mentions, Svelte
    // warns `state_referenced_locally`, since it sees the state read outside a
    // reactive position.
    //
    // It is the right shape anyway. `follow(x)` subscribes the reader to `x`,
    // and an expression that does not read `x` has no business depending on it.
    const mentioned = (expr) => {
        const names = new Set(freeNames(expr).map(pythonName));

        return inScope().filter((one) => names.has(pythonName(one)));
    };

    // The name in scope that `name` reads, in the spelling it was declared
    // under. Null when no scope holds it.
    const scoped = (name) => found(name)?.declared ?? null;

    // The iterations a group binding stands in, as Svelte finds them: every
    // `{#each}` whose names the binding reads, and then those its iterable
    // reads, from the innermost out. Their indexes keep apart two rows holding
    // one object, which the values the binding mentions cannot. Each is the
    // block's own, under a name of the walk's, which the second walk gives the
    // block, as Svelte gives it one of its own: read by the author's name, an
    // inner block's `i` stood for the outer one, and two outer rows were one.
    const iterations = (expr) => {
        const names = new Set(freeNames(expr).map(pythonName));
        const indexes = [];

        for (let at = scopes.length - 1; at > 0; at--) {
            const loop = loops.get(ids[at]);

            if (loop === undefined || !scopes[at].some((one) => names.has(pythonName(one)))) continue;

            indexed.add(ids[at]);
            indexes.push(`${EACH_INDEX}${ids[at]}`);

            for (const one of scopes[at]) names.delete(pythonName(one));
            for (const one of loop.from) names.add(pythonName(one));
        }

        return indexes;
    };

    // The scope that declares each name a binding reads, as Svelte's group key
    // holds each name's declaration: two loops that each declare `row` are two
    // groups, whatever object they hand over.
    const declarations = (expr) =>
        [...new Set(freeNames(expr).map(pythonName))].flatMap((name) => {
            const held = found(name);

            return held === null ? [] : [String(ids[held.at])];
        });

    return {
        push,
        pop,
        closeElement,
        branch,
        seeded,
        declare,
        parameters,
        rereading,
        computing,
        costly,
        inScope,
        received,
        reread,
        parameter,
        mentioned,
        scoped,
        iterations,
        declarations,

        // Whether a scope holds `name`.
        holds: (name) => found(name) !== null,

        // Whether the `name` read here is a snippet of this markup, and not a
        // name that shadows one, the parameter of a snippet or an alias of an
        // `{#each}` spelled as it is.
        snippet: (name) => {
            const held = found(name);

            return held !== null && scopes[held.at].snippets?.has(held.declared) === true;
        },

        // The id of the innermost scope, which the first walk recorded under.
        id: () => ids.at(-1),

        // A derived an expression reads (`unmemoized`), declared at the head
        // of the innermost block, or of a `<svelte:boundary>`, which then
        // catches what it raises, or at the end of the markup; and no further
        // out than the scope that declares a name the expression reads, an
        // element's template rune. At a block's end, a `<title>` the server
        // renders in place read it before its declaration, `Cannot access …
        // before initialization`: Svelte hoists a declaration over what the
        // block renders, but not over that.
        memoRow: (declaration, names) => {
            let at = scopes.length - 1;

            while (at > 0 && owners[at] !== null && owners[at] !== 'svelte:boundary') at--;

            for (const name of names) at = Math.max(at, found(name)?.at ?? 0);

            (scopes[at].memos ??= []).push(declaration);
        },

        // Where the innermost scope's own text begins, past what opened it: a
        // block's tag and the declarations it makes, the first expression of
        // an element's scope. The markup's own scope has none.
        opened: (position) => {
            const scope = scopes[scopes.length - 1];

            if (scopes.length > 1 && scope.head === undefined) scope.head = position;
        },

        // The derived the innermost scope declares (`memoRow`).
        memosAt: () => taken(scopes.length - 1),

        // And those of every scope a closing tag of this name closes.
        memosClosing: (name) => {
            const at = closedAt(owners, name, null);

            return at > 0 ? taken(at) : [];
        },

        // And those of every scope left open at the markup's end.
        memosLeft: () => taken(0),

        // The element that opened the innermost scope.
        own: (name) => {
            owners[owners.length - 1] = name;
        },

        // Whether a Svelte component holds it, whose slots Svelte fills, and
        // not an element, whose slot the browser fills from the child's own
        // attribute, a custom element's shadow root.
        slotted: () => COMPONENT.test(owners.at(-1) ?? ''),

        // The component's default slot hidden while a child of a named one
        // renders (`hidden`), from its tag until the child closes.
        hideDefault: () => {
            hidden.add(ids.at(-1));
            return ids.at(-1);
        },
        unhidesAt: (id) => unhides.set(ids.at(-1), id),
        unhide: (id) => hidden.delete(id),

        // Whether a tag of this name closes the element of the innermost scope.
        closes: (name) => closedBy(owners.at(-1), name),

        // Whether Svelte takes a `{@const}` in the innermost scope
        // (`const_tag_invalid_placement`): a block's, a component's children,
        // `<svelte:self>`'s aside, a boundary's.
        takesConst: () => {
            const owner = owners.at(-1);

            return (
                scopes.length > 1 &&
                (owner === null ||
                    owner === 'svelte:boundary' ||
                    owner === 'svelte:fragment' ||
                    (COMPONENT.test(owner) && owner !== 'svelte:self'))
            );
        },

        // The id of the scope the element a closing tag of this name closes
        // opened, undefined when no open element has the name.
        openedBy: (name) => ids[closedAt(owners, name, null)],

        // An `{#each}` noted under its scope (`iterations`).
        loop: (id, noted) => loops.set(id, noted)
    };
}

// `indexed` holds the `{#each}` blocks, by scope, that a group binding needs the
// iteration index of and whose author wrote none: the first walk finds them,
// the second gives them one.
function walk(markup, collect, onPython, seed, record, where, indexed) {
    let out = '';
    let index = 0;

    const headAt = (at) => {
        DIRECTIVE_HEAD.lastIndex = at;
        return DIRECTIVE_HEAD.test(markup);
    };
    const equalsAhead = (at) => {
        EQUALS_AHEAD.lastIndex = at;
        return EQUALS_AHEAD.test(markup);
    };
    // What keeps the attribute written straight after one this walk rewrites
    // into a braced value apart from it. Svelte reads `{label}title="t"` and
    // `hidden="{x}"title="t"`, and refuses `label={x}title="t"` and
    // `hidden={x}title="t"`, `Expected token >`.
    const apart = (at) => (/[\s/>]/.test(markup[at] ?? '>') ? '' : ' ');
    let inTag = false;
    // Inside a `<textarea>`, whose content is text and expressions and no
    // markup, as Svelte reads it and `componentParts` already does: `<Card />`
    // there is text, which this walk took for a component, wrapping it in an
    // `{#each}` Svelte refuses inside a textarea, and `<input disabled={name}>`
    // text whose expression it read as a boolean attribute, `true` shown for
    // `Ada`.
    let inTextarea = false;
    let quote = null;
    let quotedAttribute = null;
    // Whether the quoted value being read is one interpolation and nothing
    // else, `data="{value}"`.
    let quotedLone = false;
    // And, on a component, how its interpolations are handed (`unmemoized`):
    // read again when each is a name or a member, as Svelte reads such a value,
    // and held whole otherwise, as Svelte holds it.
    let quotedHanded = false;
    let region = null;

    // The index of the closing quote of a directive whose quotes are being
    // dropped, so the pair is skipped rather than written out around a value the
    // bare branch is about to rewrite.
    let unquoted = -1;

    const grouped = groupedNames(markup);

    // Every snippet this markup declares, wherever: the first walk recorded
    // them, scope by scope.
    const snippets = new Set([...seed.values()].flat());
    let snippetCount = 0;
    let debugCount = 0;
    // The blocks of a run of `{@debug}` tags, held until whitespace has to stand
    // between them, and what the whitespace of the run does.
    let debugHeld = '';
    let debugRun = null;

    // The tag being read, so that its closing `>` knows what it closed, and
    // what is written after that `>`.
    let tag = null;
    let ended = false;
    let ending = '';

    // The current tag as written, up to where the walk stands. An attribute name
    // never reaches back past its own tag and is copied through unchanged, so
    // the patterns that read "the attribute just before this character" are
    // matched here: on the input, which is one flat string, and on this tag
    // alone, which keeps the walk linear in the size of the template.
    //
    // Inside a directive whose quotes are dropped, the opening quote is in the
    // input and not in what is written, and it is the character just behind.
    let tagIn = 0;
    const tagText = () => markup.slice(tagIn, unquoted === -1 ? index : index - 1);

    // Every name the markup declares goes through here or through the two
    // writes below, which is why the refusal sits on the way in rather than at
    // each of the four constructs that can declare one. Asked of the name as
    // Python reads it, which is the name declared: `_＿x`, with a fullwidth
    // low line, takes the prefix too.
    //
    // And a word JavaScript reserves, `eval`, `let`, `arguments`, which the
    // generated code cannot bind: Svelte refused it in its own words, at a
    // column of the code the markup pass wrote.
    const refuseCompilerName = (names) => {
        const reserved = [names].flat().map(pythonName).find((one) => JS_RESERVED.has(one));

        if (reserved !== undefined) {
            throw refuse(
                new SyntaxError(
                    `svelthon — \`${reserved}\` is a reserved word in JavaScript${said()}, and a name ` +
                        `the template declares is bound in the code it becomes, which cannot bind ` +
                        `one. Rename it: Python's own convention for a name that collides with a ` +
                        `keyword is a trailing underscore, \`${reserved}_\`.`
                )
            );
        }

        const taken = [names].flat().map(pythonName).find((one) => COMPILER_PREFIX.test(one));

        if (taken === undefined) return names;

        throw refuse(
            new SyntaxError(
                `svelthon — \`${taken}\` starts with \`__brycomp_\`, which is the compiler's own ` +
                    `prefix${said()}. The markup pass names the function behind every ` +
                    `expression with it, and declares that function in the scope your name ` +
                    `is declared in, so a name of that shape takes one of theirs: the ` +
                    `declaration would read its own value from itself. Any other name is yours.`
            )
        );
    };

    const chain = scopeChain(seed, indexed, refuseCompilerName);
    const { push, pop, closeElement, branch, seeded, declare, parameters, rereading, computing, costly, received, mentioned, scoped, iterations, declarations, holds } =
        chain;

    // The `{` of the construct being read, as the author sees it. `region.start`
    // is the character after the brace, so this steps back onto it.
    const starts = where ? lineStarts(where.content) : null;
    const position = () =>
        where && region ? lineColumn(starts, where.offset + region.start - 1) : null;

    // The lines an expression written over several takes back from its
    // rewrite, a call that holds on one: Svelte places its warnings
    // on the text it compiles, and neither vite-plugin-svelte nor svelte-check
    // maps them back, so everything below was reported as many lines too high
    // (`sameLines` keeps the script's). Given back inside the rewrite's last
    // brace, where they are blank space of the expression, and all at the end
    // (`edited`): written in place, each would copy the whole output.
    const edits = [];
    const keepLines = (emitted, from, to) => {
        const source = markup.slice(from, to + 1);

        if (!source.includes('\n') || !out.endsWith('}')) return;

        const lost = source.split('\n').length - out.slice(emitted).split('\n').length;

        if (lost > 0) edits.push({ at: out.length - 1, lines: lost });
    };

    // The name of the attribute being read, and its `=`, taken back out of what
    // has been written, its `length` read off the input, which it was copied
    // from: the pass writes a name before it knows what follows it, and
    // `bind:group` becomes an action. Taken out at the end too: cut in place,
    // each cut copied the whole output, and a page of a thousand checkboxes
    // copied it a thousand times.
    const cut = (length) => {
        edits.push({ at: out.length - length, to: out.length });
    };

    // What each stretch of the output was written as, which a warning Svelte
    // makes on the output is placed back by (`placeWarning`): flat pairs, where
    // a stretch starts in the markup and in the output, one at each step after
    // which the output stands elsewhere against the markup, a rewrite of
    // another length behind it. Placed by aligning the two texts, a tag written
    // inside a Python string took the warning of the real one after it. Kept by
    // the walk that compiles, when `where.marks` asks. Read off lengths alone:
    // reading the output as it grows flattened it at each step, and the walk
    // went quadratic.
    const marks = record === null ? where?.marks : undefined;
    const mark = () => {
        if (marks !== undefined && out.length - index !== marks.at(-1) - marks.at(-2)) marks.push(index, out.length);
    };
    // And the output from `from` on, moved by text put before it.
    const shiftMarks = (from, by) => {
        for (let at = (marks?.length ?? 0) - 1; at > 0 && marks[at] >= from; at -= 2) marks[at] += by;
    };

    // The output with what is owed given back and what is cut taken out, each
    // noted where the walk stood, so in the order they stand in it, the marks
    // moved with the text they stand at.
    const edited = () => {
        let given = '';
        let at = 0;
        let next = 1;
        const moved = (upTo, to) => {
            for (; marks !== undefined && next < marks.length && marks[next] < upTo; next += 2) marks[next] = to(marks[next]);
        };

        // In the order of the text: a scope's declarations are placed at its
        // head once it has closed (`declared`).
        for (const edit of edits.sort((one, other) => one.at - other.at)) {
            moved(edit.at, (offset) => given.length + offset - at);
            given += out.slice(at, edit.at);

            if (edit.text !== undefined) {
                given += edit.text;
                at = edit.at;
            } else if (edit.lines === undefined) {
                moved(edit.to, () => given.length);
                at = edit.to;
            } else {
                given += '\n'.repeat(edit.lines);
                at = edit.at;
            }
        }

        moved(Infinity, (offset) => given.length + offset - at);

        return given + out.slice(at);
    };

    // The derived a scope declares (`memoRow`), placed at its head, or written
    // here for one that has none.
    const declared = (memos) => {
        for (const { head, text } of memos) {
            if (head === undefined) out += text;
            else edits.push({ at: head, text });
        }
    };

    // ` (src/App.svelte:14:6)`, or nothing when there is no file to name.
    const said = () => {
        const at = position();

        return at ? ` (${where.filename}:${at.line}:${at.column + 1})` : '';
    };

    // The same position, on the error object, in the shape Svelte's own
    // preprocessor errors carry.
    const refuse = (error) => {
        const at = position();

        if (at) {
            error.filename = where.filename;
            error.start = at;
            error.end = where && region ? lineColumn(starts, where.offset + region.end + 1) : at;
        }

        return error;
    };

    // A pattern a block declares and nothing can bind, told at the block.
    const refusePattern = (message) => {
        throw refuse(new SyntaxError(`svelthon — ${message}${said()}`));
    };

    // Where a template expression sits in the *source*, for a caller that needs
    // to point at it rather than compile it: the editor's highlighting above
    // all, which colours these ranges with the same parser as the `<script>`.
    //
    // The range is reported only when the text occurs exactly once inside its
    // own braces, so an ambiguous match like `{#each items as items}` yields no
    // range rather than the wrong one. A missing highlight is invisible; a
    // misplaced one teaches the reader something false.
    const locate = (expr) => {
        // `{}` has nothing to point at, and a zero-length range is the kind of
        // thing a consumer is entitled not to expect.
        if (!onPython || !region || !expr) return;

        const text = markup.slice(region.start, region.end);
        const at = text.indexOf(expr);

        if (at === -1 || at !== text.lastIndexOf(expr)) return;

        onPython(region.start + at, region.start + at + expr.length);
    };

    // `source` is what the author actually typed, when that differs from what
    // gets compiled: a handler goes through walrus() first, and a range has to
    // point at the text on screen rather than at the rewrite.
    //
    // `kind` says where the value goes, when that is not JavaScript:
    //
    //   'python'  back into Python, which reads it again: a declaration of the
    //             markup, `{x = 0.5}`, and an argument of `{@render}`. The value
    //             stays the Python one, where one bound for the DOM is made a
    //             JavaScript number, and a float would come back a `JSObject`.
    //   'lazy'    the same, for an expression whose names may not exist yet
    //             when it is prepared: a default inside a pattern, where a later
    //             name of the same pattern is still in the temporal dead zone.
    //   'scalar'  a value a binding compares by identity, a `value` or a
    //             `bind:` read: a scalar is made JavaScript's, so `0.5` twice
    //             is one value, and a container is handed over as the object it
    //             is, so an option finds its select and a group its list.
    //   'selection' the read of a `<select multiple>`'s binding: the same, item
    //             by item, for the list whose items meet the options' values.
    //   'choice'  the `value` of a control a `bind:group` binds, which only the
    //             group reads, as Python does: the same, save a value only
    //             itself is equal to, which the group gets back as it is.
    // `bound` names the block's names the expression binds for itself, which
    // are therefore not handed in: the key of an `{#each}`, see `eachKey`.
    // `followed` is false for that key alone, which `eachKey` says why.
    //
    // An expression that holds a name whose read runs code (`costly`) is
    // handed each name late, as a function that reads it, or each read ahead
    // (`handedLate`); every one of the 'lazy' kind late. Late, the compiler
    // makes the reads calls (`templateDots`). Whether a name of the script's,
    // which the expression is not handed, runs code when read is the script's
    // to say (`where.runs`); without a script to ask, any may.
    const scriptRuns = (name) => where?.runs?.(name) ?? true;

    // And a name the expression reads in a body that runs after it has, a
    // lambda's, or what a generator expression makes past its first iterable,
    // is handed late too: that body reads the name as its block holds it then,
    // as Python's closure reads its variable. Handed as a value, a function an
    // action kept read the row it was made with after the row was replaced, and
    // an index its old position. A name the body binds for itself, a
    // parameter or a target, is its own; a lambda's defaults run as it is made.
    const readLater = (text) => {
        if (!/\b(?:lambda|for)\b/.test(text)) return [];

        const tree = targetTree(`(${text}\n)`);
        const $B = globalThis.__BRYTHON__;
        const found = [];
        // The names a target binds, `x`, `(k, v)`, `*rest`, and no other: a
        // target that is a key or an attribute, `row["flag"]` or `row.flag`,
        // binds nothing and reads `row`, which a generator reads where it
        // resumes. Taken for a name it bound, `row` was handed as it was when
        // the generator was made, and a row replaced since was read, or
        // written, in its place.
        const targets = (node, names = []) => {
            if (node instanceof $B.ast.Name) names.push(node.id);
            if (node instanceof $B.ast.Starred) targets(node.value, names);
            for (const one of node.elts ?? []) targets(one, names);
            return names;
        };
        const visit = (node, later, own) => {
            if (Array.isArray(node)) return node.forEach((one) => visit(one, later, own));
            if (node === null || typeof node !== 'object' || !Array.isArray(node.constructor?._fields)) return;

            if (node instanceof $B.ast.Name) {
                if (later && node.ctx instanceof $B.ast.Load && !own.some((one) => sameName(one, node.id))) found.push(node.id);
                return;
            }
            if (node instanceof $B.ast.Lambda) {
                const { args } = node;

                visit([args.defaults, args.kw_defaults], later, own);
                visit(node.body, true, [
                    ...own,
                    ...[...args.posonlyargs, ...args.args, ...args.kwonlyargs, args.vararg, args.kwarg]
                        .filter(Boolean)
                        .map((one) => one.arg)
                ]);
                return;
            }
            if (node.generators !== undefined) {
                const lazy = later || node instanceof $B.ast.GeneratorExp;
                const bound = [...own, ...node.generators.flatMap((one) => targets(one.target))];

                visit(node.generators[0].iter, later, own);
                visit([node.elt, node.key, node.value, node.generators.map((one) => one.ifs)], lazy, bound);
                visit(node.generators.slice(1).map((one) => one.iter), lazy, bound);
                visit(node.generators.map((one) => one.target), lazy, bound);
                return;
            }
            node.constructor._fields.forEach((field) => visit(node[field], later, own));
        };

        if (tree !== null) visit(tree, false, []);
        return found;
    };

    // Whether an expression is handed its names late (`handedLate`): one whose
    // read runs code, or that a body run later reads (`readLater`). The one
    // rule for the two halves of a binding, the read (`call`) and the write
    // (`assign`): asked of the read alone, a function the write made kept the
    // row it was made with.
    const handedLater = (text, args, target = false) => {
        const later = args.length > 0 ? readLater(text) : [];
        const runs = (name) => costly(name) || later.some((one) => sameName(one, name));

        return handedLate(text, args, runs, scriptRuns, target);
    };

    const call = (expr, wrapper, source = expr, kind = '', bound = [], followed = true) => {
        const trimmed = expr.trim();
        const args = mentioned(trimmed).filter((one) => !bound.some((name) => sameName(name, one)));
        const late = args.length > 0 && (kind === 'lazy' || handedLater(trimmed, args));

        locate(source.trim());
        // The column of its opening brace, counted from zero: where every
        // refusal of this pass points.
        const at = position();
        const name = collect(trimmed, wrapper, args, false, at?.line, kind, at?.column, late);

        // follow() on the block's own names: a row of an {#each} is a plain
        // JavaScript value, not a signal, so reading `it.label` registers
        // nothing by itself. This is what subscribes the row's block to the row.
        const value = (arg) => (followed ? `${FOLLOW}(${received(arg)})` : received(arg, false));
        const handed = (arg) => (late ? `() => ${value(arg)}` : value(arg));

        return `${name}(${args.map(handed).join(', ')})`;
    };

    // The write half of a binding: the same text, compiled as an assignment
    // target rather than as an expression. No locate(): it is the same source
    // text the read half already reported, and a range must not be sent twice.
    //
    // The value crosses through `pyBind`, which is where a JavaScript number
    // becomes a Python one. It is the only conversion a binding makes, and every
    // binding makes it here rather than each at its own site.
    //
    // The target's names are handed as the read's are (`call`): late when one
    // runs code anywhere but first, so `bag[0 if True else x]` reads no `x` on
    // a write either, where the write read it, ran its default, and lost what
    // was typed.
    const assign = (expr, crossing = BIND_VALUE) => {
        const args = mentioned(expr.trim());
        const late = handedLater(expr.trim(), args, true);
        const at = position();
        const name = collect(expr.trim(), '', args, true, at?.line, '', at?.column, late);
        const value = (arg) => `${FOLLOW}(${received(arg)})`;
        const rest = args.map((arg) => (late ? `() => ${value(arg)}` : value(arg)));

        return `${name}(${[`${crossing}(${BOUND_VALUE})`, ...rest].join(', ')})`;
    };

    // The group action, in one place for the two spellings of `bind:group`.
    //
    // It takes the read, the write, and the value the tag was given: the DOM
    // keeps only the text of that value, so a number bound from `value={1}`
    // comes back as "1" and matches nothing. See `tagValue` for why the node
    // cannot answer this.
    // A quoted value, compiled the way Svelte compiles it:
    //
    // - **One interpolation and nothing else** is not text. `value="{n}"` binds
    //   the number `1`, exactly as `value={n}` does.
    // - **Text around an interpolation** is a concatenation, and it *changes*:
    //   read off the node, it would be read whenever the action happens to run,
    //   which is not ordered against Svelte writing the attribute.
    //
    // So the parts are compiled here and joined here, under the rules the
    // attribute itself is built by, since the two have to give one string:
    //
    // - each interpolation through `__brycomp_text`, as the main pass compiles an
    //   attribute's: `None` is empty and `False` is `False`, where `String()`
    //   would give `None` and `false`;
    // - each literal decoded as Svelte decodes it, asked of Svelte's own parser:
    //   `a&amp;{n}` is `a&1` on the node and in the model alike.
    //
    // A lone interpolation keeps its typed value. A value with no interpolation
    // is left to the node: it is static text and nothing can move it.
    const quotedValue = (text, quote, kind = '') => {
        const pieces = [];
        let at = 0;
        let literal = 0;

        while (at < text.length) {
            if (text[at] !== '{') {
                at += 1;
                continue;
            }

            const end = closingBrace(text, at);

            if (end === -1) break;

            if (at > literal) pieces.push({ literal: text.slice(literal, at) });

            pieces.push({ expression: text.slice(at + 1, end) });
            at = end + 1;
            literal = at;
        }

        if (literal < text.length) pieces.push({ literal: text.slice(literal) });

        if (!pieces.some((one) => one.expression !== undefined)) return 'undefined';
        if (pieces.length === 1) return call(pieces[0].expression, '', undefined, kind);

        return pieces
            .map((one) =>
                one.expression !== undefined
                    ? call(one.expression, CALLS.text)
                    : JSON.stringify(attributeText(one.literal, quote))
            )
            .join(' + ');
    };

    // A binding's read/write pair, one rule for its two spellings,
    // `bind:value={x}` and `bind:value`. Svelte compares what the read gives: a
    // scalar is made JavaScript's and a container kept as the object it is
    // (`scalar`), and the value of a `<select multiple>`, a list each of whose
    // items meets an option's `value`, is made so item by item (`selection`).
    // `multiple` is read off the whole tag, Svelte requiring it static there,
    // as the last word on it (`selectMode`).
    //
    // What comes back is crossed the same way: the selection Svelte writes is
    // an array, a list in Python (`__brycomp_pybridge.selected`).
    //
    // A name the markup declared is read the same way, its cell holding the
    // Python value, and written by the setter itself, see `declaredHere`.
    //
    // A `<select>` whose `multiple` a spread may give or take is read and
    // written as Svelte reads it, by what the element is. The value is read as
    // a value handed over is, None the `undefined` an option's None is, and
    // made what the comparison wants once the element has said which. Read as
    // Python's, None stayed None, and no option's matched it. The read asks
    // `select.multiple` of the select an action registers, written before it
    // (`spreadSelect`), under its place in the markup; the read is a function
    // of its own per element, which claims its element the first time it runs,
    // so two selects sharing a binding, the rows of an `{#each}` and the
    // renders of a snippet each keep theirs. The write, which Svelte hands no
    // element, is told by the options of the selects at that place
    // (`selectWrite`).
    // A binding writes back to what it binds, and a call, a literal or an
    // operation takes no write: Brython refused the setter written for it,
    // `(c.upper()) = __brycomp_value`, in the words of code the author never wrote.
    // Svelte's own rule, said in Python's: a name, an attribute or an item, or
    // the pair of functions Svelte takes (`functionPair`). A tuple to unpack
    // the value into is none of them: `(a, b) = __brycomp_value` unpacked typed text
    // into two names, two characters in silence and any other length raising.
    const WRITABLE = ['Name', 'Attribute', 'Subscript'];

    // `bind:group` takes no pair of functions, as Svelte's does not
    // (`bind_group_invalid_expression`): its write is the group's own list.
    const refuseUnwritable = (directive, expr) => {
        const node = targetTree(`(${expr}\n)`);

        if (node === null || WRITABLE.some((one) => node instanceof globalThis.__BRYTHON__.ast[one])) return;

        const group = directive === 'bind:group';
        const pair = group && functionPair(expr) !== null;

        throw refuse(
            new SyntaxError(
                `svelthon — \`${directive}\` writes back to what it binds, and \`${expr.trim()}\` ` +
                    `${pair ? 'is a pair of functions, which Svelte refuses there' : 'takes no write'}${said()}: ` +
                    `bind a name, an attribute or an item${group ? '' : `, or a getter and a setter, \`${directive}={get, put}\``}.`
            )
        );
    };

    // Svelte's function binding, `bind:value={get, put}`, between parentheses
    // or not: a pair, the read calling the first and the write the second,
    // with the value. Each half as written, cut where the tree places it.
    const functionPair = (expr) => {
        const source = `(${expr}\n)`;
        const node = targetTree(source);

        if (!(node instanceof globalThis.__BRYTHON__.ast.Tuple) || node.elts.length !== 2) return null;

        const lines = source.split('\n');
        const offset = (line, column) => lines.slice(0, line - 1).reduce((sum, one) => sum + one.length + 1, 0) + column;

        return node.elts.map((one) => source.slice(offset(one.lineno, one.col_offset), offset(one.end_lineno, one.end_col_offset)));
    };

    // A class written as a string, or as a choice between such, `"a" if on else
    // "b"`, written so Svelte reads which classes it may be: through its adapter
    // it was a call, which Svelte takes for any class, and a selector no element
    // could take went unwarned (`css_unused_selector`). The test is Python's,
    // read for its truth as an `{#if}` reads it. Null for any other expression.
    const knownClass = (expr) => {
        const source = `(${expr}\n)`;
        const ast = globalThis.__BRYTHON__.ast;
        const lines = source.split('\n');
        const offset = (line, column) => lines.slice(0, line - 1).reduce((sum, one) => sum + one.length + 1, 0) + column;
        const known = (node) => {
            if (node instanceof ast.Constant && typeof node.value === 'string') return JSON.stringify(node.value);
            if (!(node instanceof ast.IfExp)) return null;

            const [body, orelse] = [known(node.body), known(node.orelse)];

            if (body === null || orelse === null) return null;

            const test = source.slice(offset(node.test.lineno, node.test.col_offset), offset(node.test.end_lineno, node.test.end_col_offset));

            return `(${unmemoized(test, call(test, CALLS.truthy))} ? ${body} : ${orelse})`;
        };

        return known(targetTree(source));
    };

    const spreadSelect = (directive, expr) => {
        if (directive !== 'bind:value' || tag?.name !== 'select' || selectMode(markup, tag.start) !== 'element') return null;

        tag.select ??= selects++;

        const key = `${NAMESPACE}, ${tag.select}`;

        return { action: `use:__brycomp_pybridge.selectShape={[${key}]}`, key, read: `__brycomp_select_${tag.select}` };
    };

    // The two halves of a function binding are evaluated once, where the
    // binding is made, as Svelte evaluates them, and the read and the write
    // call the functions they gave, handed in as they are (`__brycomp_get`, `__brycomp_put`):
    // `make_put()` evaluated by every write made a new setter per keystroke,
    // and a count its closure kept started over.
    const heldRead = (wrapper, kind) => {
        const at = position();

        return `${collect('__brycomp_get()', wrapper, ['__brycomp_get'], false, at?.line, kind, at?.column)}(__brycomp_get)`;
    };

    const heldWrite = (crossing) => {
        const at = position();

        return `${collect('__brycomp_put', '', ['__brycomp_put'], 'call', at?.line, '', at?.column)}(${crossing}(${BOUND_VALUE}), __brycomp_put)`;
    };

    const boundPair = (directive, expr) => {
        const pair = functionPair(expr);

        if (pair === null) refuseUnwritable(directive, expr);

        // What the binding reads, and how it writes what crosses back.
        const reading = (wrapper, kind) => (pair === null ? call(expr, wrapper, undefined, kind) : heldRead(wrapper, kind));
        const written = (crossing) =>
            pair !== null ? heldWrite(crossing) : declaredHere(expr) ? declaredWrite(expr, crossing) : assign(expr, crossing);
        const getter = (text) => (pair === null ? text : `((__brycomp_get) => ${text})(${call(pair[0], '', undefined, 'python')})`);
        const setter = (write) => {
            const text = `(${BOUND_VALUE}) => ${write}`;

            return pair === null ? text : `((__brycomp_put) => ${text})(${call(pair[1], '', undefined, 'python')})`;
        };

        const shaped = spreadSelect(directive, expr);

        if (shaped !== null) {
            const crossing = `__brycomp_pybridge.selectWrite(${shaped.key})`;
            const write = written(crossing);
            const value = reading(CALLS.bound, 'child');

            return (
                `${getter(`function ${shaped.read}() { return __brycomp_pybridge.selectRead(${value}, ${shaped.key}, ${shaped.read}); }`)}, ` +
                setter(write)
            );
        }

        const multiple = directive === 'bind:value' && tag?.name === 'select' && selectMode(markup, tag.start) === 'multiple';
        const crossing = multiple ? SELECTED_VALUE : BIND_VALUE;
        const write = written(crossing);
        if (heldChild() !== null) {
            return `${getter(`() => ${forChild(reading(CALLS.bound, 'child'), 'scalar')}`)}, ${setter(write)}`;
        }

        // A binding Svelte reads for truth, on an element: the Python value,
        // its truth taken as an attribute of that name takes it, on this side
        // of the expression, where an absence is still `undefined`. A
        // component's prop of that name is the author's value, read below.
        //
        // An element's read crosses a derived of its own (`boundRead`): a
        // value that has not changed hands the element nothing.
        if (onElement(tag) && truthBinding(directive.slice('bind:'.length))) {
            return `${getter(`__brycomp_pybridge.boundRead(() => __brycomp_pybridge.boundTruth(${reading('', 'python')}))`)}, ${setter(write)}`;
        }

        const read = multiple ? 'selection' : toPythonChild() ? 'child' : 'scalar';
        const reader = `() => ${reading(CALLS.bound, read)}`;

        // And so does what `<svelte:window>` and `<svelte:document>` bind: a
        // window scrolled on one axis had its other axis set back to the value
        // it held, when both were members of one dict. But `bind:this`, whose
        // getter Svelte hands nothing to the element and rewrites itself, its
        // parameters the values of the blocks around it, `(row) => …`: wrapped,
        // the getter kept reading `row` as the block's own signal, and a
        // `bind:this={row.ref}` in an `{#each}` raised as the component mounted.
        const derived = tag !== null && !isComponent(tag) && directive !== 'bind:this';

        return `${getter(derived ? `__brycomp_pybridge.boundRead(${reader})` : reader)}, ${setter(write)}`;
    };

    // Whether the tag being read is a child written in Python, which is handed
    // the Python value itself, a `Price(float)` with its class and a `15.0`
    // still a float, by every way a prop is written: by name, short, spread,
    // bound, and under a name beginning with `on`, which may be a callback or
    // data. None is handed as `undefined`, the absence a Svelte prop reads its
    // default for, as at every door. A JavaScript child is handed
    // JavaScript's own. `<svelte:self>` is the component being compiled,
    // which is written in Python.
    const toPythonChild = () =>
        isComponent(tag) &&
        tag.held === undefined &&
        (tag.name === 'svelte:self' || where?.pythonChildren?.has(tag.name) === true);

    // What a tag holds its child by, when its file does not tell its language:
    // a name the markup binds, a snippet's parameter, an `{#each}` item, one
    // the script assigned, `Selected = Child if wide else Native`, an import
    // from a package, a module that re-exports it or a namespace, or the
    // `this` of `<svelte:component>`. Null for a tag its file names. Its
    // language is known only once it is handed: each prop is made Python and
    // converted for that child, `__brycomp_pybridge.child`. The child is read once, as
    // Svelte reads a tag, into a name of its own (`heldTag`), unless it is an
    // import's own name, which reads again with nothing run (`wrap`).
    const heldSource = (one) => {
        if (!isComponent(one)) return null;

        // `this={X}`, or `this="{X}"`, a lone interpolation between quotes,
        // which Svelte reads as the same expression. The attribute is skipped
        // whole where the walk meets it (`thisFrom`, `thisTo`).
        if (one.name === 'svelte:component') {
            const value = tagValue(markup, one.start, 'this');
            if (value === null) return null;

            let start = value.start;
            let end = value.end;

            if (!value.braced) {
                const open = markup.indexOf('{', start);
                const lone = open !== -1 && !markup.slice(start, open).trim() && closingBrace(markup, open);

                if (!lone || lone === -1 || lone > end || markup.slice(lone + 1, end).trim()) return null;
                start = open + 1;
                end = lone;
            }

            one.thisFrom = value.start - 1;
            one.thisTo = value.end;
            region = { start, end };
            const read = call(markup.slice(start, end), CALLS.bound);
            region = null;
            return { read, wrap: true, expr: markup.slice(start, end) };
        }

        if (one.name.includes(':')) return null;

        const [head, ...rest] = one.name.split('.');
        const local = scoped(head);

        // A child reached through an attribute, `<Holder.Child />`, is read as
        // Python reads it, as `this={Holder.Child}` is, and followed: written
        // as JavaScript, it read an instance's attribute, a slot, a property
        // or a class's name as the property of that name, undefined, and the
        // child was not there, and a child put in its place was not read
        // again.
        if (rest.length > 0) return { read: call(one.name, CALLS.bound), wrap: true, expr: one.name };

        // And a child held by a name, of the markup or of the script, is read
        // the same way: as Python reads the name, `<Ｃard />` being `Card`,
        // and handed over as Svelte takes a child, `None` as no child at all.
        // Read as JavaScript, the first was not defined and the second was
        // called.
        if (local !== null) return { read: call(one.name, CALLS.bound), wrap: true, expr: one.name };
        if (where?.imported === undefined) return null;

        // A child named by its own file is known; an import read again is
        // the same binding, with nothing run, so it needs no capture.
        if (rest.length === 0 && (where.pythonChildren.has(head) || where.javascriptChildren.has(head))) return null;
        if (where.imported.has(head)) return { read: one.name, wrap: false };

        return { read: call(one.name, CALLS.bound), wrap: true, expr: one.name };
    };
    // Every name of the component as Python reads it, as a snippet's is
    // declared: `𝓢velthonElement0` is `SvelthonElement0` to Python. Its
    // script's too, in whose scope a name of the root is declared.
    const taken = new Set(identifiers(where?.content ?? markup).map(pythonName));
    let heldCount = 0;
    const heldTag = (prefix = 'SvelthonChild') => {
        let name;
        do name = `${prefix}${heldCount++}`;
        while (taken.has(name));
        return name;
    };
    // The open tags that read once what they render (`capture`), by scope:
    // the tag that closes one ends what it opened.
    const captures = new Map();

    // What a tag reads once is bound to its own name where the tag stands,
    // under the same condition and in the same scope, with nothing between the
    // tag and what encloses it that Svelte reads through: an `{#each}` of one
    // row hid the keyed block `animate:` asks for and the block a local
    // transition plays with, a snippet set back the namespace an element
    // gives a `<svelte:element>`, and a `{@const}` moved before the elements
    // around the tag was read where its parent rendered nothing, out of reach
    // of a snippet declared inside. A `{@const}` where Svelte takes one, and
    // elsewhere one in a `<svelte:boundary>` around the tag, which passes on
    // errors and pending work it has no snippet for, and which local
    // transitions and namespaces see through.
    const capture = (name, read, one, expr) => {
        const bound = `{@const ${name} = ${read}}`;

        // A child a component's named slot takes, `slot="tools"`, a function of
        // the scope around the component (`hidden`): what the tag reads is
        // declared there, the tag and its `slot` left as they are written.
        // Beside the tag, the declaration went to the default slot's function
        // and the tag to the named one's, which read a name never declared
        // there.
        if (one.named !== undefined) {
            chain.memoRow(`{const ${name} = $derived(${read})}`, mentioned(expr));
            return { opening: '', ending: '' };
        }

        if (chain.takesConst()) return { opening: bound, ending: '' };

        return { opening: `<svelte:boundary>${bound}`, ending: '</svelte:boundary>' };
    };

    // The selects a spread may make multiple, numbered in markup order.
    let selects = 0;

    const heldChild = () => tag?.held ?? null;
    const forChild = (read, kind = '') => `__brycomp_pybridge.child(${heldChild()}, ${read}, ${JSON.stringify(kind)})`;

    // Whether the tag is a custom element, as Svelte tells one
    // (`is_custom_element_node`): an element whose name holds a dash, or that
    // an `is` names. Read off the tag once, when an attribute first asks. A
    // `<svelte:element>` is one when the name it renders holds a dash, which
    // Svelte reads off the node (`element.nodeName.includes('-')`), an `is`
    // aside: known here when `this` is text, and as it renders otherwise
    // (`elementSource`).
    const custom = (one) =>
        one !== null &&
        onElement(one) &&
        (one.custom ??=
            one.name === 'svelte:element'
                ? staticElement(one)?.includes('-') === true
                : one.name.includes('-') || tagNames(markup, one.start).has('is'));

    // The name a `<svelte:element>` renders when its `this` is text and
    // nothing else, `this="my-list"`, or undefined.
    const staticElement = (one) => {
        const value = tagValue(markup, one.start, 'this');

        if (value === null || value.braced) return undefined;

        const text = markup.slice(value.start, value.end);

        return text.includes('{') ? undefined : text;
    };

    // The read of a `<svelte:element>`'s `this` when it is not text alone,
    // braced, a lone interpolation between quotes, or text around one, which
    // Svelte concatenates. Read once under a name of its own (`capture`), as
    // the child of a `<svelte:component>` is (`heldSource`), which each
    // attribute of the boolean table asks as it renders whether it names a
    // custom element. The attribute is skipped whole where the walk meets it
    // (`thisFrom`, `thisTo`).
    const elementSource = (one) => {
        if (one.name !== 'svelte:element' || staticElement(one) !== undefined || !asksCustom(one)) return null;

        const value = tagValue(markup, one.start, 'this');
        if (value === null) return null;

        let start = value.start;
        let end = value.end;
        let read;

        if (value.braced) {
            region = { start, end };
            read = call(markup.slice(start, end), CALLS.bound);
        } else {
            const open = markup.indexOf('{', start);
            const lone = loneInterpolation(markup, start - 1, closingBrace);

            if (lone !== -1) {
                start = open + 1;
                end = lone - 1;
                region = { start, end };
                read = call(markup.slice(start, end), CALLS.bound);
            } else {
                region = { start, end };
                read = quotedValue(markup.slice(start, end), value.quote);
            }
        }

        region = null;
        one.thisFrom = value.start - 1;
        one.thisTo = value.end;
        one.thisText = markup.slice(start, end);
        return read;
    };

    // Whether a tag holds what asks whether it is a custom element: an
    // attribute of the boolean table, by name or as a shorthand, a spread,
    // which may give one, or an attribute of text a Python value is written
    // into, which a custom element takes as it is, `payload={rows}` a list.
    // Any other reads its name as Svelte does.
    const asksCustom = (one) =>
        tagSpreads(markup, one.start) ||
        [...tagNames(markup, one.start)].some((name) => TRUTH_WRAPPERS.has(attributeWrapper(name)) || pythonText(one, name)) ||
        TRUTH_NAMES.some((name) => tagValue(markup, one.start, name) !== null);

    const pythonText = (one, name) => {
        if (name === 'this' || !textAttribute(name) || name.includes(':') || name.startsWith('on')) return false;

        const value = tagValue(markup, one.start, name);

        return value !== null && (value.braced || markup.slice(value.start, value.end).includes('{'));
    };

    // Whether the author wrote an action on the tag.
    const actioned = (one) => (one.actioned ??= [...tagNames(markup, one.start)].some((name) => name.startsWith('use:')));

    // Svelte's legacy event directive, `on:change`, which Svelte 5 deprecates
    // (`event_directive_deprecated`): Svelthon starts from Svelte 5 and takes
    // the event attribute that replaces it, as it refuses `{@const}`.
    const legacyEvent = (name) => {
        if (!name.startsWith('on:')) return;

        const [directive, ...modifiers] = name.split('|');
        const attribute = `on${directive.slice(3)}${modifiers.includes('capture') ? 'capture' : ''}`;
        const others = modifiers.some((one) => one !== 'capture');

        throw refuse(
            new SyntaxError(
                `svelthon — \`${name}\` is Svelte's legacy event directive, which Svelte 5 deprecates: Svelthon takes ` +
                    `the event attribute, \`${attribute}={…}\`` +
                    (others ? ', and the handler does what a modifier did, `event.preventDefault()` or `event.stopPropagation()`' : '') +
                    said()
            )
        );
    };

    const groupAction = (expr) => {
        // On an `<input>` alone, which Svelte refuses anywhere else,
        // `bind_invalid_target`, a `<svelte:element>` included, where the
        // action this becomes would be taken by any element: a `<select>` or a
        // `<div>` would compile, bound to nothing.
        if (tag !== null && tag.name !== 'input') {
            throw refuse(new SyntaxError(`svelthon — \`bind:group\` can only be used with \`<input>\`${said()}`));
        }

        // Once on an element, as Svelte allows it (`attribute_duplicate`):
        // where the tag wrote `checked` itself, a second compiled, its control
        // in two groups that each took it from the other.
        if (tag?.grouped) {
            throw refuse(new SyntaxError(`svelthon — \`bind:group\` is written twice on one element${said()}: attributes need to be unique`));
        }

        if (tag !== null) tag.grouped = true;
        refuseUnwritable('bind:group', expr);

        // Nor onto a snippet's parameter, which Svelte refuses
        // (`bind_group_invalid_snippet_parameter`): the renders of a snippet are
        // no rows its group can tell apart.
        const $B = globalThis.__BRYTHON__;
        let root = targetTree(`(${expr}\n)`);

        while (root instanceof $B.ast.Subscript || root instanceof $B.ast.Attribute) root = root.value;

        if (root instanceof $B.ast.Name && chain.parameter(root.id)) {
            throw refuse(
                new SyntaxError(
                    `svelthon — \`bind:group\` cannot bind to \`${root.id}\`, a snippet parameter, ` +
                        `which Svelte refuses (\`bind_group_invalid_snippet_parameter\`)${said()}`
                )
            );
        }

        // The Python list itself: the group compares with Python's `==`, and
        // its inputs know each other by the list they share.
        const read = call(expr, '', undefined, 'python');

        // A name the markup declared is Svelte's cell, which Svelte writes
        // itself: `assign` would hand it to a `def` as a parameter and write
        // that. The value still crosses into Python on the way.
        const own = declaredHere(expr);
        const write = own ? declaredWrite(expr, BIND_VALUE) : assign(expr);
        const found = tag === null ? null : tagValue(markup, tag.start);
        const outer = region;

        // No locate(): the attribute reports its own range where it is written,
        // and `bind:group={n} value={n}` would otherwise report the binding's
        // range a second time, the two texts being the same.
        region = null;

        // The value stays the Python one, which the group compares as Python
        // does: the attribute makes it a JavaScript scalar for the DOM, and a
        // NaN, or an instance of a subclass of float, int or str, is then
        // another value.
        // A `value` written bare is `true`, as Svelte reads it: taken for none,
        // its click wrote the browser's `""`.
        const bare = found === null && tag !== null && tagNames(markup, tag.start).has('value');
        const value =
            found === null
                ? bare
                    ? 'true'
                    : 'undefined'
                : found.braced
                  ? call(markup.slice(found.start, found.end), '', undefined, 'python')
                  : quotedValue(markup.slice(found.start, found.end), found.quote, 'python');

        region = outer;

        // And the binding itself, as Python reads it rather than as it is
        // spelled (`targetKey`): `bag["selected"]` and `bag[ 'selected' ]` are
        // one target. The action needs to know which inputs belong together.
        // Two bindings may hold one list
        // (`left = shared`, `right = shared`), and sharing a value is not sharing
        // a binding, so the list they hold is not what identifies a group.
        //
        // And the instance, as its namespace. Two *instances* of one component
        // have the same binding text and may have been handed the same list
        // (`selected = initial`, with one empty list passed to both), so neither
        // of the two halves above tells them apart. The namespace is the thing
        // every element of one instance shares and no other instance has.
        //
        // And the template names the binding mentions, which are what tell the
        // rows of an `{#each}` apart: `row.picked` is one target per `row`.
        // The list the row holds cannot stand in for them, since two rows may
        // be handed one default list and are still two targets. A cell the
        // markup declared is its own target, told by its token. And the scope
        // each name is declared in, as Svelte's key holds it (`declarations`).
        const cell = own ? `${CELL}${scoped(bareName(expr))}` : null;
        const where =
            cell !== null && holds(cell)
                ? [cell]
                : [
                      ...declarations(expr),
                      ...mentioned(expr.trim()).map((one) => chain.reread(one) ?? one),
                      ...iterations(expr)
                  ];

        // And `checked` for the server, which runs no action: Svelte's server
        // writes it for its own group, from the model, when the tag has a value,
        // a checkbox being one whose `type` is the static text `checkbox`. With
        // no node to read static text off, the server is handed the text. A tag
        // that writes `checked` itself, by the attribute or by `bind:checked`,
        // is checked by it, as Svelte's is, and gets no second one, which
        // Svelte refused beside the binding as `attribute_duplicate`.
        //
        // The text as Svelte reads it, its character references decoded
        // (`attributeText`): `type="check&#98;ox"` is a checkbox, which, its
        // notation compared, the server took for a radio, and wrote unchecked.
        const kind = tag === null ? null : tagValue(markup, tag.start, 'type');
        const names = tag === null ? null : tagNames(markup, tag.start);

        // A `type` that is not text Svelte refuses beside its own binding
        // (`attribute_invalid_type`), which this pass takes away from it: the
        // server tells a checkbox's list from a radio's value by the text, and
        // the action, as Svelte's group, by the type the node had first.
        if (
            tag !== null &&
            (kind === null ? names.has('type') : kind.braced || markup.slice(kind.start, kind.end).includes('{'))
        ) {
            if (kind !== null) region = { start: kind.start, end: kind.end };
            throw refuse(
                new SyntaxError(`svelthon — 'type' attribute must be a static text value if input uses two-way binding${said()}`)
            );
        }

        const boxes =
            kind !== null && !kind.braced && attributeText(markup.slice(kind.start, kind.end), kind.quote) === 'checkbox';
        const served =
            found !== null && value === 'undefined'
                ? JSON.stringify(attributeText(markup.slice(found.start, found.end), found.quote))
                : value;
        const checked =
            names !== null && (names.has('checked') || names.has('bind:checked'))
                ? ''
                : ` checked={__brycomp_pybridge.groupChecked(() => ${read}, () => ${served}, ${boxes})}`;

        // And whether the field evaluates its value, which any value but static
        // text is, braced, the shorthand, or text between quotes holding an
        // interpolation: the browser then reads the one the field evaluated,
        // where Svelte wrote it (`group`). Evaluated a second time for the
        // group, `"v-{next_id()}"` gave the model another value than the
        // field's, and the control unchecked itself.
        const fielded = found !== null && (found.braced || value !== 'undefined');

        // Named, and such a value a getter, which Svelte's read of the action's
        // value evaluates, following it (`deep_read_state`), and nothing else:
        // in an array, it was evaluated at the install and again at that read,
        // three times in all with the field's, where Svelte's own group
        // evaluates it twice.
        // Static text, the text the tag declares, as Svelte keeps it in
        // `__value`: read off the node, an action writing its `value` moved the
        // choice the control stood for.
        const chosen = fielded ? `get chosen() { return ${value}; }` : `chosen: ${served}`;

        // And whether a spread may write the value, which then has none where
        // it leaves the node none (`group`).
        const spread = tag !== null && tagSpreads(markup, tag.start);
        const given =
            `current: ${read}, write: (${BOUND_VALUE}) => ${write}, ${chosen}, fielded: ${fielded}, ` +
            `binding: ${JSON.stringify(targetKey(expr))}, scope: ${NAMESPACE}, where: [${where.join(', ')}], spread: ${spread}`;

        // Where the author wrote an action, Svelte installs its group among the
        // actions, where it is written, once the page has hydrated: the
        // binding becomes an action. Elsewhere it is installed as the template
        // is made, before any attachment runs, and the binding becomes an
        // attachment first in the tag, a spread's where the tag holds one, the
        // spread's attachments running first (`groupAttach`), and one more for
        // its end (`groupEnd`). An action of ours made Svelte put the element's
        // other handlers and bindings off until the actions ran.
        if (actioned(tag)) return `use:${GROUP_ACTION}={{ ${given} }}${checked}`;

        const lead = spread
            ? `{...__brycomp_pybridge.groupLead(() => ({ ${given} }))}`
            : `{@attach __brycomp_pybridge.groupAttach(() => ({ ${given} }))}`;

        edits.push({ at: tag.outAt + 1 + tag.name.length, text: ` ${lead} {@attach __brycomp_pybridge.groupEnd}` });

        return checked.trimStart();
    };

    // `bind:group` on a component, where `group` is an ordinary prop and none of
    // the group machinery applies. Svelte still refuses the read/write pair
    // there: its check is on the *name* of the binding, wherever it is written,
    // and answers `bind:group can only bind to an Identifier or MemberExpression`.
    //
    // So the pair any other binding has, crossing as it does, is handed over
    // as a member of a name, which it accepts, see `__brycomp_pybridge.pair`.
    //
    // Anything but a name is refused rather than guessed.
    const componentGroup = (target) => {
        if (bareName(target) !== null) {
            return `__brycomp_pybridge.crossing[__brycomp_pybridge.pair(${boundPair('bind:group', target)})]`;
        }

        throw refuse(
            new SyntaxError(
                `svelthon — \`bind:group={${target}}\` on a component${said()} can only ` +
                    `bind a plain name. On a component \`group\` is an ordinary prop, and ` +
                    `Svelte refuses the read/write pair for a binding of that name wherever ` +
                    `it is written, so the expression has to be one Svelte can read itself. ` +
                    `Bind a name, or give the prop another one.`
            )
        );
    };

    // A `bind:` whose target is a name the *markup* declared, a `{x = e}` or a
    // block's own alias, cannot be written by `assign`. The generated `def`
    // receives that name as a parameter, so `x = value` would assign to the
    // parameter and the write would die with the call. Silently.
    //
    // Svelte already knows how to write those, so the setter writes the name
    // itself. In Svelte 5.56.9, a tag-declared `$state.raw` that nothing writes
    // to compiles to a bare binding, and Svelte upgrades it to a real signal the
    // moment an assignment targets it.
    //
    // The read still goes through Python: the cell holds a Python value, which
    // the DOM reads only once made its own, a float a number and `None` empty.
    const declaredHere = (expr) => {
        const name = bareName(expr);

        return name !== null && scoped(name) !== null;
    };

    // A binding's write to a name the markup declared, Svelte's cell: the value
    // crossed into Python, and followed as the declaration's is
    // (`__brycomp_pybridge.state`), or a list a child put there and then let go of
    // repainted nothing when it changed.
    //
    // A bare parameter of a snippet is no cell, read where it is written
    // (`snippetParameters`), and Svelte refuses to bind its own parameter.
    //
    // A field an `{#each}` unpacks by key is read where it is written too, and
    // Svelte refuses to bind one, `each_item_invalid_assignment`: what it
    // reads is the row's.
    const declaredWrite = (expr, crossing) => {
        if (chain.reread(bareName(expr)) !== null && chain.parameter(bareName(expr))) {
            throw refuse(
                new SyntaxError(
                    `svelthon — \`${bareName(expr)}\` is a parameter of its snippet${said()}, which Svelte ` +
                        `refuses to bind or reassign: it reads what \`{@render}\` hands it. Bind what the ` +
                        `argument holds instead, where the snippet is rendered.`
                )
            );
        }
        if (chain.reread(bareName(expr)) !== null) {
            throw refuse(
                new SyntaxError(
                    `svelthon — \`${bareName(expr)}\` is unpacked from a row of its \`{#each}\`${said()}, which ` +
                        `Svelte refuses to bind or reassign: it reads the row. Bind the row's own field instead, ` +
                        `\`row.${bareName(expr)}\` with the row named, or the list and its index.`
                )
            );
        }

        return `${scoped(bareName(expr))} = __brycomp_pybridge.state(${crossing}(${BOUND_VALUE}))`;
    };

    // `(x := …)` writes through the namespace, which holds the module's names
    // and nothing else. A name the markup declared is not there, so the write
    // would land on a module name of the same spelling, creating one if it had
    // to. Silently, and in the wrong scope.
    //
    // Refused rather than supported: `bind:` writes those names already, and a
    // handler that wants to toggle something has the script for it. What is
    // missing is the ability to *write* a markup name from a handler, and none
    // of the 889 components of the corpus asks for it.
    const refuseMarkupWalrus = (rewritten, source) => {
        const refused = source.includes(':=') ? pythonRefusal(rewritten) : null;

        if (refused !== null) throw refuse(new SyntaxError(`svelthon — ${refused}${said()}`));

        for (const { name, parameter } of assignedNames(rewritten)) {
            if (parameter) {
                throw refuse(
                    new SyntaxError(
                        `svelthon — \`${name} := …\` writes the component's \`${name}\`, as \`global ${name}\` would${said()}, ` +
                            `and \`${name}\` is a parameter of the lambda around it, which Python refuses to make global: ` +
                            `rename the parameter`
                    )
                );
            }
            if (scoped(name) === null) continue;

            throw refuse(
                new SyntaxError(
                    `svelthon — \`${name}\` is declared by the markup${said()}, and \`:=\` ` +
                        `writes the script's names, so \`{${source.trim()}}\` would write a ` +
                        `different \`${name}\`. Use \`bind:\` to write a name the markup ` +
                        `declared, or declare \`${name}\` in the script.`
                )
            );
        }
    };

    // A Python expression read where Svelte reads the author's own, in the
    // effect that renders it, each time that effect runs, a text or the value
    // of an element's attribute. Svelte holds a call in a derived of its own
    // until what the call read changes, and every Python expression is a call:
    // the page kept the field of a JavaScript object changed in place when it
    // rendered again for another reason, where Svelte's showed the new one,
    // a link in a loop opened the record it had left, and a spread left a
    // button enabled that Svelte's disabled.
    //
    // One that calls nothing (`callsAnything`) is read from a derived of its
    // own while it reads only Python's, which tells of its changes, and afresh
    // at each render once it reads JavaScript's own data, which nothing
    // follows (`__brycomp_pybridge.reading`): written with no call, which Svelte holds
    // in no derived of its own, and naming the derived, which tells Svelte the
    // value moves. Read afresh whatever it read, thirty of them cost a page
    // that renders often three times what Svelte's cost, and a hundred rows
    // two and a half times what they did.
    //
    // The derived is declared at the end of the block that reads it, a row or
    // a snippet's parameter in its scope, or of the markup (`memoRow`), where
    // Svelte hoists a declaration, and holds the value itself, which Svelte
    // compares: a row whose value is the same renders nothing again. In a
    // `<svelte:boundary>`, it is declared there, and what it raises the
    // boundary catches. One the author wrote a call in keeps its derived, as
    // Svelte keeps a call's.
    //
    // And a prop handed to a component (`handed`), which its child reads where
    // a Svelte child reads the getter its parent wrote, at each read: through
    // a getter, and a Svelte child under a Python parent posted the ticket the
    // parent had left. The getter is made once, beside the derived: made at
    // each read, it cost a hundred children read again at each count 7 %. A
    // prop written by name that is neither a name nor a member (`readByMember`)
    // is held in its derived, as Svelte holds one of its own in one
    // (`should_wrap_in_derived`), and so is the whole value between quotes it
    // is part of (`held`); a spread Svelte reads again unless it calls
    // something. The getter tells a Python child that its parent is Python,
    // which weighed its own reads of JavaScript's data (`__brycomp_pybridge.handed`),
    // so that the child takes no read of it for one no signal follows.
    const unmemoized = (inner, read, text = false, handed = false) => {
        const called = /^(__brycomp_expr_\w+)\(/.exec(read);
        const calls = callsAnything(inner);

        // Weighed in its derived (`__brycomp_pybridge.reading`), and afresh beside it
        // by a getter made once with what it reads: made at each read, with
        // the functions it hands, a Python child of a JavaScript parent paid
        // for them at each render.
        const memo = (name) => `{const ${name}_memo = $derived(__brycomp_pybridge.reading(__brycomp_expr_reread, '${name}', () => ${read}))}`;
        const reader = (name, value) =>
            `{const ${name}_read = { expression: () => ${read}, held: () => ${name}_memo, get value() { return ${value}; } }}`;
        const afresh = (name) => `__brycomp_pybridge.reading(__brycomp_expr_reread, '${name}', this.expression, this.held)`;

        if (handed && called !== null) {
            const name = called[1];
            const again = !calls && (handed === 'spread' || (handed === 'prop' && readByMember(inner)));

            chain.memoRow(
                again
                    ? memo(name) +
                          reader(name, `__brycomp_pybridge.handed(__brycomp_expr_reread.${name} ? ${afresh(name)} : ${name}_memo)`)
                    : `{const ${name}_memo = $derived(${read})}{const ${name}_read = { get value() { return __brycomp_pybridge.handed(${name}_memo); } }}`,
                mentioned(inner.trim())
            );

            return `${name}_read.value`;
        }

        if (calls) return read;

        if (called !== null) {
            const name = called[1];

            chain.memoRow(memo(name) + reader(name, afresh(name)), mentioned(inner.trim()));

            return `(__brycomp_expr_reread.${name} ? ${name}_read.value : ${name}_memo)`;
        }

        return text && mentioned(inner.trim()).some((one) => chain.reread(one) !== null) ? `({ get value() { return ${read}; } }).value` : read;
    };

    // A read handed on through a call of the pass's own, which Svelte would hold
    // in a derived with the read: through a getter, which it holds in none,
    // once the expression calls nothing (`unmemoized`). One the author wrote a
    // call in keeps the derived Svelte makes of the whole, as Svelte keeps a
    // call's: in the getter, `{**make()}` was called at each render.
    const readThrough = (inner, read, through, again = !callsAnything(inner)) =>
        again ? `({ get value() { return ${through(unmemoized(inner, read))}; } }).value` : through(read);

    // An element where a text attribute or a spread comes before a spread:
    // what each gives is kept at its place in the order written, in a row of
    // the element's own instance, declared beside it as a derived is
    // (`memoRow`), an attribute's under its name and a spread's as it is
    // (`null`), which the element's last spread settles as Svelte merges them
    // (`__brycomp_pybridge.held`, `settled`). A row for the whole module, a
    // page rendered in an attribute's value emptied the one being filled.
    let slots = 0;
    const slotted = (tag) => {
        tag.slot ??= { name: `__brycomp_slot_${slots++}`, names: [] };

        return tag.slot;
    };
    const keeping = (kept, name) => (read) => {
        kept.names.push(name);

        return `__brycomp_pybridge.held(${kept.name}, ${kept.names.length - 1}, ${read})`;
    };
    const settling = (kept, later) => (read) => {
        chain.memoRow(`{const ${kept.name} = []}`, []);

        return `__brycomp_pybridge.settled(${kept.name}, ${later}, ${JSON.stringify(kept.names)}, ${read})`;
    };

    // The last spread's read, which settles (`settling`), through a getter even
    // where the author wrote a call, whose derived it reads, as Svelte holds a
    // call's in one: held there, it settled nothing when only what came before
    // it changed.
    const keptRead = (inner, read, through) => {
        if (!callsAnything(inner)) return readThrough(inner, read, through, true);

        // The walk that only collects names reads a stand-in.
        const called = /^(__brycomp_expr_\w+)\(/.exec(read);

        if (called === null) return `({ get value() { return ${through(read)}; } }).value`;

        chain.memoRow(`{const ${called[1]}_held = $derived(${read})}`, mentioned(inner.trim()));

        return `({ get value() { return ${through(`${called[1]}_held`)}; } }).value`;
    };

    // How the interpolations of a component's value between quotes, from its
    // opening quote `at`, are handed (`quotedHanded`).
    const handedBetween = (at, closing) => {
        for (let i = at + 1; i < markup.length && markup[i] !== closing; i++) {
            if (markup[i] !== '{') continue;

            const end = closingBrace(markup, i);

            if (end === -1) break;
            if (callsAnything(markup.slice(i + 1, end)) || !readByMember(markup.slice(i + 1, end))) return 'held';

            i = end;
        }

        return 'prop';
    };

    // `{}` holds no expression, which Svelte refuses: in the text or as the
    // value of an attribute it rendered nothing
    const refuseEmpty = (inner) => {
        if (uncomment(inner).trim() === '') {
            throw refuse(new SyntaxError(`svelthon — \`{}\` holds no expression to read${said()}`));
        }
    };

    // The text an expression renders (`unmemoized`), in a prop a component is
    // handed as well (`handed`).
    const rendered = (inner, handed = false) => {
        refuseEmpty(inner);

        return unmemoized(inner, call(inner, CALLS.text), true, handed);
    };

    // What an attribute's value compiles to, by its name and the tag it is on.
    // One place, for both spellings: `onclick={onclick}` and `{onclick}` are
    // one attribute, and the shorthand had a decision of its own that knew only
    // the truth-read wrappers, so a handler, a callback prop and a None crossed
    // raw when written the short way.
    const attributeValue = (name, inner) => {
        refuseEmpty(inner);

        if (HANDLER.test(name)) {
            // A handler is the one place a template expression is allowed to
            // write: it runs on an event, not during a render, where Svelte
            // rejects a write to state, and rightly so.
            const rewritten = walrus(inner);

            refuseMarkupWalrus(rewritten, inner);

            // On an element it is a DOM handler, whose return nobody reads. On
            // a component it is a prop like any other, a callback the child may
            // well read the answer of, so it crosses as every prop does: one
            // published function, its result converted, sync or awaited. It
            // still writes, since the child calls it on an event.
            // The adapting call is not the author's: written as one only when
            // the author's own expression is one, so Svelte warns about None
            // where it warns about `undefined`, after `save()` and not after a
            // name holding an optional handler. `?? undefined` is a form
            // Svelte reads as no call, and changes no value. Read again each
            // time the child reads it, as any other prop (below): a callback or
            // a text a field of a JavaScript object holds, replaced in place,
            // stayed the first one the call answered.
            if (heldChild() !== null) {
                const again = !callsAnything(inner) && readByMember(inner);

                return `{${readThrough(inner, call(rewritten, CALLS.bound, inner, 'child'), (read) => forChild(read), again)}}`;
            }
            if (isComponent(tag)) return `{${unmemoized(inner, call(rewritten, CALLS.bound, inner, toPythonChild() ? 'child' : ''), false, 'prop')}}`;

            const adapted = `${EVENT_WRAPPER}(${call(rewritten, '', inner)})`;

            // What calls nothing read at each event, as Svelte reads it, in a
            // handler of the form it writes, but a function written in place:
            // written as a call, Svelte kept it in a derived, and a callback a
            // field of a JavaScript object held, replaced in place, stayed the
            // first one, by a member, a conditional or an `or`. A walrus, which
            // writes, is a call once rewritten.
            if (!callsAnything(rewritten) && !writesFunction(inner)) return `{function (...$$args) { ${adapted}?.apply(this, $$args); }}`;

            return calledAtTop(inner) ? `{${adapted}}` : `{${adapted} ?? undefined}`;
        }

        if (CLASS_DIRECTIVE.test(name)) return `{${unmemoized(inner, call(inner, CALLS.truthy))}}`;

        // `--rate={value}` on a component is no prop of the child's: Svelte
        // writes it into the wrapper it makes around the child, a CSS custom
        // property JavaScript reads. Crossed as for a JavaScript child, whatever
        // the child is written in: kept Python for a Python child, a float was
        // written `[object Object]` into the style.
        if (name.startsWith('--') && (isComponent(tag) || heldChild() !== null)) return `{${unmemoized(inner, call(inner, CALLS.bound))}}`;

        // `class`, which Svelte hands to `clsx`, and the boolean attributes,
        // which the DOM reads for truth: both read Python's truth instead.
        const wrapper = wrapperFor(name, tag, custom(tag));

        // On a `<svelte:element>` whose name is known as it renders, the value
        // goes as it is to a custom element and as its truth to any other,
        // asked of that name (`__brycomp_pybridge.element`), read through a getter
        // (`readThrough`) from a box made anew at each read (`__brycomp_boxed`): held
        // in a derived, a field of a JavaScript object changed in place left a
        // button enabled that Svelte's disabled, and the list itself, changed
        // in place, would have been the same value to Svelte.
        if (tag?.element !== undefined && TRUTH_WRAPPERS.has(wrapper)) {
            return `{${readThrough(inner, call(inner, CALLS.boxed, undefined, 'python'), (boxed) => `__brycomp_pybridge.element(${tag.element}, ${JSON.stringify(wrapper)}, ${boxed}[0], ${JSON.stringify(name)})`)}}`;
        }

        const known = wrapper === CALLS.class && tag?.element === undefined ? knownClass(inner) : null;

        if (known !== null) return `{${known}}`;
        if (wrapper) return `{${onElement(tag) ? unmemoized(inner, call(inner, wrapper)) : call(inner, wrapper)}}`;

        // `href={website}` with nothing to show: None goes out as undefined so
        // Svelte drops the attribute rather than writing the word "None" into
        // it. In a template the default failure is absence. The same wrapper
        // the bindings use: the boundary is the same one, and a prop passed to a
        // child is read back as None on the other side regardless.
        //
        // A `value` is what a binding compares by identity, an `<option>`
        // against its `<select>`, so a container keeps its own, and a scalar
        // is still compared by value. The `value` of a control a `bind:group`
        // binds is read by the group alone, which compares it as Python does
        // (`choice`).
        //
        // A prop is read again as an attribute is (`unmemoized`), each time
        // the child reads it, when Svelte reads its own so (`readByMember`).
        if (heldChild() !== null) {
            const kind = name === 'value' ? 'scalar' : '';
            const again = !callsAnything(inner) && readByMember(inner);

            return `{${readThrough(inner, call(inner, CALLS.bound, undefined, 'child'), (read) => forChild(read, kind), again)}}`;
        }

        const grouped = !isComponent(tag) && tag !== null && tagNames(markup, tag.start).has('bind:group');
        const kind = toPythonChild() ? 'child' : name !== 'value' ? '' : grouped ? 'choice' : 'scalar';

        // An attribute of text on an element (`textAttribute`), its value
        // alone between the braces: written as Python writes it, as it is with
        // text around it (`rendered`), one value having one rendering; a
        // property Svelte sets to the value, a `volume`, a `defaultValue`,
        // takes it as it is, as does a custom element's property, and one of a
        // `<svelte:element>` whose name makes a custom element as it renders
        // (`__brycomp_pybridge.element`).
        //
        // A text that raises raises as it is read, but where a spread written
        // after it may override it (`__brycomp_heldAttr`), where the element's
        // last spread raises it if none does (`slotted`).
        if (kind === '' && onElement(tag) && !custom(tag) && textAttribute(name)) {
            const words = tagWords(markup, tag.start);
            const held = words.lastIndexOf(SPREAD_WORD) > words.indexOf(name.toLowerCase());
            const wrapper = held ? CALLS.heldAttr : CALLS.attr;
            const kept = held ? slotted(tag) : null;
            const keep = kept === null ? (read) => read : keeping(kept, name.toLowerCase());

            if (tag.element !== undefined) {
                const through = (boxed) => keep(`__brycomp_pybridge.element(${tag.element}, "${wrapper}", ${boxed}[0], ${JSON.stringify(name)})`);
                const read = call(inner, CALLS.boxed, undefined, 'python');

                return `{${readThrough(inner, read, through)}}`;
            }

            return `{${kept === null ? unmemoized(inner, call(inner, wrapper)) : readThrough(inner, call(inner, wrapper), keep)}}`;
        }

        const read = call(inner, CALLS.bound, undefined, kind);

        return `{${onElement(tag) ? unmemoized(inner, read) : isComponent(tag) ? unmemoized(inner, read, false, 'prop') : read}}`;
    };

    const refuseLet = (name) => {
        throw refuse(
            new SyntaxError(
                `svelthon — \`${name}\` is Svelte 4 slot syntax${said()}, which ` +
                    `\`{#snippet}\` replaced. It takes a binding pattern rather than a ` +
                    `value, so there is nothing here to read as Python: pass a snippet ` +
                    `to the component instead.`
            )
        );
    };

    while (index < markup.length) {
        mark();

        const char = markup[index];

        if (inTag) {
            // The `this` of a `<svelte:component>` that holds its child, or of
            // a `<svelte:element>` that renders a name known as it renders:
            // read once already, where the child or the name was bound.
            if ((tag?.held !== undefined || tag?.element !== undefined) && tag.thisFrom === index) {
                const named = tagText().match(ATTRIBUTE_NAME);

                if (named) cut(named[0].length);
                index = tag.thisTo + 1;
                continue;
            }

            if (quote) {
                // `class="badge {statut.lower()}"`, an interpolation inside a
                // quoted attribute value. Svelte concatenates it into a string,
                // so it renders like any other text and goes through __brycomp_text.
                // A lone one, `data="{value}"`, is the value itself, as Svelte
                // reads it, and compiles as the bare spelling does, between the
                // author's quotes: Svelte warns about those on a component as
                // it does about its own.
                if (char === '{') {
                    const end = closingBrace(markup, index);

                    const named = quotedAttribute || '';

                    // A value of `<svelte:options>` between quotes is Svelte's
                    // configuration too, as it is bare: `customElement="{null}"`
                    // was read as Python's `null` and refused.
                    if (end !== -1 && tag !== null && tag.name === 'svelte:options') {
                        out += markup.slice(index, end + 1);
                        index = end + 1;
                        continue;
                    }

                    if (end !== -1 && !DIRECTIVE.test(named) && !HANDLER.test(named)) {
                        region = { start: index + 1, end };

                        const written = markup.slice(index + 1, end).trim();

                        if (SPREAD(written)) throw refuse(spreadOutOfPlace(written, said(), named));

                        const inner = markup.slice(index + 1, end);
                        // A class among the text, as Svelte reads one (`knownClass`).
                        const known = !quotedLone && named === 'class' && onElement(tag) && tag.element === undefined ? knownClass(inner) : null;
                        const emitted = out.length;

                        out += quotedLone ? attributeValue(named, inner) : known !== null ? `{${known}}` : `{${rendered(inner, quotedHanded)}}`;
                        keepLines(emitted, index, end);
                        region = null;
                        index = end + 1;
                        continue;
                    }
                }

                if (char === quote) quote = null;
            } else if (attributeStarts(markup, index) && headAt(index)) {
                // A directive that names a function: `use:`, a transition or
                // `animate:`. Its head is a Python expression like any other
                // and so is its value, so both are compiled where they are
                // written and handed to the runtime's adapter, which Svelte
                // calls by a name that always exists. See `directiveAction`.
                DIRECTIVE_HEAD.lastIndex = index;
                const [whole, kind, head, modifiers] = DIRECTIVE_HEAD.exec(markup);
                const after = index + whole.length;

                // The value: braced, or one interpolation between quotes, with
                // any whitespace around the `=`, as HTML allows and Svelte reads
                // it. A value in no form Svelte takes for a directive is left as
                // written, for Svelte to refuse.
                let value = null;
                let next = after;
                let at = after;

                while (/\s/.test(markup[at] ?? '')) at += 1;

                if (markup[at] === '=') {
                    at += 1;
                    while (/\s/.test(markup[at] ?? '')) at += 1;

                    if (markup[at] === '{') {
                        const end = closingBrace(markup, at);

                        if (end !== -1) {
                            value = { start: at + 1, end };
                            next = end + 1;
                        }
                    } else if (markup[at] === '"' || markup[at] === "'") {
                        const end = loneInterpolation(markup, at, closingBrace);

                        if (end !== -1) {
                            value = { start: at + 2, end: end - 1 };
                            next = end + 1;
                        }
                    }

                    if (value === null) {
                        out += whole;
                        index = after;
                        continue;
                    }
                }

                region = { start: index + kind.length + 1, end: index + kind.length + 1 + head.length };
                const callee = call(head, '', undefined, 'python');

                region = value;
                const read = value === null ? '' : call(markup.slice(value.start, value.end), '', undefined, 'python');
                // An action's value is read through as Svelte reads it, where
                // Svelte watches it (`watched`): the array hides it from Svelte.
                const argument = value === null ? '' : kind === 'use' ? `, __brycomp_pybridge.watched(${read})` : `, ${read}`;

                region = null;
                // The head as a thunk: read by the adapter when the directive is
                // installed, and so no dependency of the value Svelte watches.
                // Braced now, where `use:act="{x}"` was not: see `apart`.
                out += `${kind}:${DIRECTIVE_ADAPTER[kind]}${modifiers}={[${JSON.stringify(head)}, () => ${callee}${argument}]}`;
                if (markup[next - 1] !== '}') out += apart(next);
                index = next;
                continue;
            } else if (index === unquoted) {
                // The closing quote of a directive whose opening one was
                // dropped: the value between them has already been written in
                // its bare form, and braced: see `apart`.
                unquoted = -1;
                out += apart(index + 1);
                index += 1;
                continue;
            } else if (char === '"' || char === "'") {
                const named = (tagText().match(ATTRIBUTE_NAME) || [])[1] || '';
                // A lone interpolation between quotes is the value itself, as
                // Svelte reads it. A directive, an attribute whose value is read
                // for truth, and the `value` of a group's control, which the
                // group reads typed off the field, drop their quotes for the
                // bare branch; any other attribute keeps them.
                const grouped = named === 'value' && tag !== null && tagNames(markup, tag.start).has('bind:group');
                const lone = loneInterpolation(markup, index, closingBrace);

                if (lone !== -1 && (directive(named) || wrapperFor(named, tag, custom(tag)) || grouped)) {
                    unquoted = lone;
                    index += 1;
                    continue;
                }

                quote = char;
                quotedAttribute = named;
                quotedLone = lone !== -1;
                quotedHanded = isComponent(tag) && handedBetween(index, char);
            } else if (char === '{') {
                const end = closingBrace(markup, index);
                if (end === -1 && swallowed(markup, index)) {
                    region = { start: index + 1, end: index + 1 };
                    throw refuse(swallowedBrace(said()));
                }
                if (end !== -1) {
                    // `<svelte:options>` is read by Svelte's compiler rather
                    // than rendered, and its values have to be literals in
                    // Svelte's own grammar. They are configuration, not
                    // expressions, so they cross untouched, `customElement={{…}}`
                    // included, which is how shadow mode and props are
                    // configured.
                    if (tag !== null && tag.name === 'svelte:options') {
                        out += markup.slice(index, end + 1);
                        index = end + 1;
                        continue;
                    }

                    const attribute = tagText().match(ATTRIBUTE_NAME);
                    const glued = attribute ? null : tagText().match(UNQUOTED_VALUE);
                    const inner = markup.slice(index + 1, end);
                    const trimmed = inner.trim();
                    const attached = keyword(trimmed, '@');
                    const emitted = out.length;

                    region = { start: index + 1, end };

                    if (attribute) {
                        if (LET_DIRECTIVE.test(attribute[1])) refuseLet(attribute[1]);

                        if (SPREAD(trimmed)) {
                            throw refuse(spreadOutOfPlace(trimmed, said(), attribute[1]));
                        }

                        // A binding becomes a read/write pair; `bind:group` is
                        // the one Svelte will not take a pair for and keeps its
                        // text. A handler is Python, and what it yields is made
                        // callable from JavaScript. Everything else, a
                        // component prop included, is Python.
                        if (GROUP_DIRECTIVE.test(attribute[1]) && !isComponent(tag)) {
                            // On an element only: see `COMPONENT`. `type` is read
                            // off the node at run time, and `value` off the tag,
                            // which is the one attribute this rule looks at.
                            cut(attribute[0].length);
                            out += groupAction(inner);
                        } else if (GROUP_DIRECTIVE.test(attribute[1])) {
                            out += `{${componentGroup(trimmed)}}`;
                        } else if (DIRECTIVE.test(attribute[1])) {
                            const shaped = spreadSelect(attribute[1], inner);

                            if (shaped !== null) {
                                cut(attribute[0].length);
                                out += `${shaped.action} ${attribute[1]}=`;
                            }
                            out += `{${boundPair(attribute[1], inner)}}`;
                        } else {
                            legacyEvent(attribute[1]);
                            out += attributeValue(attribute[1], inner);
                        }
                    } else if (glued) {
                        // `style:color=red{variable}`: an unquoted value with an
                        // interpolation glued onto it, which Svelte reads as text
                        // followed by an expression. The brace does not open an
                        // attribute of its own: read as the shorthand below, the
                        // text before it would become a name nobody wrote,
                        // `redvariable={…}`.
                        out += directive(glued[1])
                            ? markup.slice(index, end + 1)
                            : `{${rendered(inner)}}`;
                    } else if (trimmed.startsWith('**')) {
                        // `{**attrs}` spreads a Python dict, whose keys become
                        // attributes. Python's own spelling, because Python has
                        // one: everywhere an expression can be written, it is
                        // written the way Python writes it. The output is
                        // JavaScript's `...`, since that is what Svelte reads.
                        //
                        // A shallow copy, so that Svelte's diff against the
                        // previous render sees a mutation: that is what a
                        // JavaScript spread does by itself.
                        // On an element, each key is read by its name as the
                        // attribute it becomes, the `value` of a control a
                        // `bind:group` binds as the group reads it. On a child
                        // written in Python, each value is handed over as a
                        // prop written by name is, the Python value itself.
                        //
                        // On an element, a text one of its keys raised raises as
                        // it is read, but for a key an attribute or a spread
                        // written after it may override (`later`, the names
                        // written after it, `__brycomp_spreadBefore`).
                        const grouped = onElement(tag) && tagNames(markup, tag.start).has('bind:group');
                        const after = tagWords(markup, end + 1);
                        const later = after.includes(SPREAD_WORD) ? null : JSON.stringify(after);
                        const spreadWrapper = !onElement(tag)
                            ? CALLS.spread
                            : !grouped && custom(tag)
                              ? CALLS.spreadCustom
                              : later !== null
                                ? `${CALLS.spreadBefore}(${later}, ${grouped ? 'True' : 'False'})`
                                : grouped
                                  ? CALLS.spreadChoice
                                  : CALLS.spreadElement;

                        // And on a `<svelte:element>` whose name is known as it
                        // renders, each key asked of that name, as an attribute
                        // written by name is (`__brycomp_pybridge.elementSpread`).
                        //
                        // On an element, read where Svelte reads its own spread,
                        // with the element's other attributes, as any value of
                        // an attribute is (`unmemoized`): held, the object a
                        // JavaScript parent replaced in place left a button
                        // enabled that Svelte's disabled. The call naming the
                        // element is read through a getter (`readThrough`), from
                        // the entries the spread reads, a fresh object at each
                        // read (`__brycomp_spreadEntries`): the dict itself, the derived
                        // held the same object once it was changed in place,
                        // which Svelte took for no change. On a component, as
                        // any prop is, each time the child reads one, and from
                        // the entries too on a component a tag holds.
                        const spreadExpression = trimmed.slice(2);

                        // A spread of nothing, which compiled to one of an
                        // empty call, where Svelte refuses `{...}`.
                        if (spreadExpression.trim() === '') {
                            throw refuse(
                                new SyntaxError(
                                    `svelthon — \`{**}\` spreads nothing${said()}: a spread names the mapping ` +
                                        `whose entries become the attributes, \`{**attrs}\`.`
                                )
                            );
                        }

                        // On an element where a text attribute or a spread comes
                        // before a spread, what it gives is kept (`slotted`), and
                        // the last spread settles what each gave: a text that
                        // raised and nothing written after it overrode raises.
                        // Held to the write, a spread written after it with no
                        // such key left it in a property Svelte sets to a
                        // boolean, `translate`, which took it for true. An
                        // element with one spread alone, and what is written
                        // after the last, are read as they were.
                        const plain = onElement(tag) && heldChild() === null && !toPythonChild() && spreadWrapper !== CALLS.spreadCustom;
                        const kept = plain && (later === null || tag.slot !== undefined) ? slotted(tag) : null;
                        const keep = kept === null ? (read) => read : later === null ? keeping(kept, null) : settling(kept, later);

                        out +=
                            heldChild() !== null
                                ? `{...${readThrough(spreadExpression, call(spreadExpression, CALLS.spreadEntries, undefined, 'python'), (entries) => forChild(entries, 'spread'))}}`
                                : toPythonChild()
                                  ? `{...${unmemoized(spreadExpression, call(spreadExpression, CALLS.spreadPython, undefined, 'python'), false, 'spread')}}`
                                  : tag?.element !== undefined
                                    ? `{...${(kept !== null && later !== null ? keptRead : readThrough)(spreadExpression, call(spreadExpression, CALLS.spreadEntries, undefined, 'python'), (entries) => keep(`__brycomp_pybridge.elementSpread(${tag.element}, ${entries}, ${CALLS.event}, ${grouped}, ${later ?? 'true'})`))}}`
                                    : kept !== null
                                      ? `{...${(later !== null ? keptRead : readThrough)(spreadExpression, call(spreadExpression, spreadWrapper), keep)}}`
                                      : onElement(tag) || isComponent(tag)
                                        ? `{...${unmemoized(spreadExpression, call(spreadExpression, spreadWrapper), false, isComponent(tag) && 'spread')}}`
                                        : `{...${call(spreadExpression, spreadWrapper)}}`;
                    } else if (trimmed.startsWith('...')) {
                        throw refuse(
                            new SyntaxError(
                                `svelthon — a spread is written \`{**${trimmed.slice(3).trim()}}\`` +
                                    `${said()}, the way Python spreads a mapping. \`...\` is ` +
                                    `Python's Ellipsis, not a spread, and it keeps that meaning ` +
                                    `everywhere an expression is read.`
                            )
                        );
                    } else if (attached?.name === 'attach' && attached.rest !== '') {
                        // `{@attach fn}` sits inside the tag rather than around
                        // it, so it is read here. What it holds is Python like
                        // every other expression, and what that yields is a
                        // function Svelte calls with the element, so it goes
                        // through the same wrapper a handler does, which trims
                        // the call to the declared arity, converts the element,
                        // and hands the teardown back.
                        out += `{@attach ${ATTACH_WRAPPER}(${call(attached.rest, '')})}`;
                    } else if (SHORTHAND_ATTRIBUTE.test(trimmed)) {
                        // {name}, Svelte's shorthand for name={name}. Expanding
                        // it is what routes the read through the namespace, and
                        // therefore through the accessor; and it is expanded
                        // into exactly what the long spelling compiles to, so
                        // the two cannot route a handler, a callback prop or a
                        // None differently. Kept apart from an attribute glued
                        // to it, as the brace kept it: see `apart`.
                        out += `${trimmed}=${attributeValue(trimmed, trimmed)}${apart(end + 1)}`;
                    } else if (trimmed.startsWith('@')) {
                        throw refuse(unknownTag(trimmed, 'tag', ATTACHMENTS, said()));
                    } else {
                        out += markup.slice(index, end + 1);
                    }

                    keepLines(emitted, index, end);
                    region = null;
                    index = end + 1;
                    continue;
                }
            } else if (char === '>') {
                inTag = false;

                // An element's body is a scope of its own: Svelte
                // emits `const row = …` inside a JavaScript block for a snippet
                // written in a `<div>` as much as in a `<Card>`, so the name
                // dies at the closing tag. Seeding it any wider would replace a
                // Python NameError with a JavaScript ReferenceError, which is
                // the same failure with a worse message.
                // A void element has no body, and the list is HTML's: `<Input>`
                // is a component, with a body, and its closing tag pops a scope
                // its opening must have pushed.
                const selfClosing = markup[index - 1] === '/';

                // Svelte's own test, the exact name: `<Textarea>` is a component.
                if (tag?.name === 'textarea' && (tag.closing || !selfClosing)) inTextarea = !tag.closing;

                if (tag && tag.closing) closeElement(tag.name);
                else if (tag && (isComponent(tag) || !VOID.has(tag.name.toLowerCase())) && !selfClosing) {
                    push([]);
                    chain.own(tag.name);
                    if (tag.ending !== undefined) captures.set(chain.id(), tag);
                    if (tag.named !== undefined) chain.unhidesAt(tag.named);
                } else if (tag?.named !== undefined) chain.unhide(tag.named);

                if (tag?.ending !== undefined && (tag.closing || selfClosing)) ending = tag.ending;
                ended = true;
            }

            // `bind:value` on its own ends here, at a space, a slash or the
            // closing bracket, so this is where the name is complete; and the
            // absence of an `=` is certain once no `=` follows the whitespace,
            // which Svelte allows before it: `bind:value = {v}` is the long
            // form. Outside a quoted value only: the words of
            // `value="a bind:foo b"` are text. And where an attribute begins
            // (`attributeStarts`): `title=bind:checked` is a value, which a
            // binding was written into, and `title=let:item` no slot.
            if (quote === null && /[\s/>]/.test(char)) {
                const text = tagText();
                const begins = (match) => match !== null && attributeStarts(markup, tagIn + match.index);
                const word = text.match(BARE_ATTRIBUTE);
                const bare = begins(word) ? word[1] : undefined;

                if (bare !== undefined && LET_DIRECTIVE.test(bare)) refuseLet(bare);
                if (bare !== undefined) legacyEvent(bare);

                const shorthand = text.match(SHORTHAND);
                const short = begins(shorthand) && !equalsAhead(index) ? shorthand : null;
                if (short && short[2] !== 'bind') {
                    out += `=${attributeValue(short[1], short[3])}`;
                } else if (short) {
                    // `bind:value|important` too, whose modifier Svelte reads
                    // past: left as written, Svelte bound its own `let`.
                    const name = short[3];
                    const written = short[0];

                    // The same test the long form makes, against the same
                    // pattern: `bind:group` refuses the pair for the reason
                    // written above `GROUP_DIRECTIVE`, in both its spellings.
                    if (GROUP_DIRECTIVE.test(short[1]) && !isComponent(tag)) {
                        cut(written.length);
                        out += groupAction(name);
                    } else if (GROUP_DIRECTIVE.test(short[1])) {
                        out += `={${componentGroup(name)}}`;
                    } else {
                        const shaped = spreadSelect(short[1], name);

                        if (shaped !== null) {
                            cut(written.length);
                            out += `${shaped.action} ${written}`;
                        }
                        out += `={${boundPair(short[1], name)}}`;
                    }
                }
            }

            // The tag ends only now, its last shorthand having been read
            // against it.
            if (ended) tag = null;

            out += char + ending;
            ended = false;
            ending = '';
            index++;
            continue;
        }

        // Text up to the textarea's own closing tag, which is a tag.
        if (char === '<' && inTextarea) {
            TEXTAREA_CLOSE.lastIndex = index;

            if (!TEXTAREA_CLOSE.test(markup)) {
                out += char;
                index++;
                continue;
            }
        }

        if (char === '<') {
            // An HTML comment is not a tag. Quotes mean nothing inside one, and
            // an apostrophe, as in `aujourd'hui`, would otherwise open a string that
            // never closes, silently leaving the whole rest of the template in
            // JavaScript.
            if (markup.startsWith('<!--', index)) {
                const close = markup.indexOf('-->', index);
                const stop = close === -1 ? markup.length : close + 3;

                out += markup.slice(index, stop);
                index = stop;
                continue;
            }

            TAG_OPEN.lastIndex = index;
            const named = TAG_OPEN.exec(markup);

            // `start` is where the group action reads the tag's `value` from,
            // which is the only rule that looks at an attribute other than its
            // own, and may find it on either side of the binding.
            // Inside a textarea the one tag is its closing tag, which Svelte
            // reads in any case: `</TEXTAREA>` closes it, and so leaves the text.
            tag = named ? { closing: named[1] === '/', name: inTextarea ? 'textarea' : named[2], start: index, outAt: out.length } : null;

            // `<mfenced>`, which MathML Core left out and no browser draws, the
            // one element whose attribute of the boolean table, `open`, is text.
            // An element only, as Svelte tells one: a component `<Mfenced>` was
            // refused.
            if (tag && !tag.closing && !isComponent(tag) && tag.name.toLowerCase() === 'mfenced') {
                region = { start: index, end: index + 1 + tag.name.length };
                throw refuse(
                    new SyntaxError(
                        `svelthon — \`<mfenced>\` is obsolete${said()}: MathML Core left it out and browsers do not draw it. ` +
                            `Write its delimiters as \`<mo>\` elements, \`<mrow><mo>[</mo>…<mo>]</mo></mrow>\`.`
                    )
                );
            }

            if (tag && !tag.closing && chain.closes(tag.name)) pop();

            inTag = true;
            tagIn = index;

            // A tag that holds its child is read once, under a name of its own
            // (`capture`), closing tag included.
            if (tag?.closing) {
                declared(chain.memosClosing(tag.name));

                const opener = captures.get(chain.openedBy(tag.name));

                tag.ending = opener?.ending;
                if (opener?.held !== undefined) {
                    tag.held = opener.held;
                    out += `</${opener.held}`;
                    index += named[0].length;
                    continue;
                }
            } else if (tag) {
                const slot = chain.slotted() ? tagValue(markup, tag.start, 'slot') : null;

                if (slot !== null && !slot.braced && markup.slice(slot.start, slot.end) !== 'default') tag.named = chain.hideDefault();

                const source = heldSource(tag);

                if (source !== null && !source.wrap) tag.held = source.read;
                else if (source !== null) {
                    tag.held = heldTag();
                    const { opening, ending } = capture(tag.held, source.read, tag, source.expr);
                    tag.ending = ending;
                    out += `${opening}<${tag.held}`;
                    index += named[0].length;
                    continue;
                }

                // A `<svelte:element>` whose `this` is read as it renders
                // (`elementSource`), once, under a name of its own.
                const element = source === null ? elementSource(tag) : null;

                if (element !== null) {
                    tag.element = heldTag('SvelthonElement');
                    const { opening, ending } = capture(tag.element, element, tag, tag.thisText);
                    tag.ending = ending;
                    out += `${opening}<svelte:element this={${tag.element}}`;
                    index += named[0].length;
                    continue;
                }
            }

            out += char;
            index++;
            continue;
        }

        if (char !== '{') {
            out += char;
            index++;
            continue;
        }

        // Moved past what a `{@debug}` takes with it, the whitespace after it.
        // A `{` no `}` closes is an error for Svelte as well, which read the
        // rest as JavaScript and said `Unterminated regular expression` of
        // `{a</p>`.
        let end = closingBrace(markup, index);
        if (end === -1) {
            region = { start: index + 1, end: index + 1 };
            throw refuse(swallowed(markup, index) ? swallowedBrace(said()) : unclosedBrace(said()));
        }

        const inner = markup.slice(index + 1, end);
        const opened = inner.trim();
        // A block's head and a tag are Python after their sign, comments
        // included, and what is left of them goes into the markup Svelte
        // reads (`{@render f(x)}` keeps its tail): a comment there has to go
        // first. Only after the sign, which for a block is itself a `#`.
        const trimmed = /^[#:@]/.test(opened) ? opened[0] + uncomment(opened.slice(1)).trim() : opened;
        const emitted = out.length;

        region = { start: index + 1, end };

        if (trimmed.startsWith('#')) {
            // Every block holds an expression, so a keyword with nothing after
            // it is not one: `{#if}` is refused by the sentence below, as it
            // was when the gate was a literal space.
            const opened = keyword(trimmed, '#');
            const opens = (name) => opened !== null && opened.name === name && opened.rest !== '';

            // The expression that opens a block is read where the block stands,
            // so it is compiled before the block's scope opens: a snippet of
            // the body, preloaded into that scope, is not a name the head sees.
            if (opens('if')) {
                const condition = call(opened.rest, CALLS.truthy);

                push([]);
                out += `{#if ${condition}}`;
            } else if (opens('each')) {
                // The block's scope, known once its names are declared.
                let id;
                const declare = (names, generated, costly, rereads) => {
                    push(names, generated);
                    computing(costly);
                    rereading(rereads);
                    id = chain.id();
                };

                out += eachBlock(trimmed, declare, call, refusePattern, {
                    rows: () => `${EACH_ROWS}${id}`,
                    index: (keyed) => (keyed || indexed.has(id) ? `${EACH_INDEX}${id}` : null),
                    noted: (from) => chain.loop(id, { from })
                });
            } else if (opens('key')) {
                // Svelte re-creates the block when the value changes, by
                // identity: `__brycomp_key` keeps it for a container and an instance,
                // and gives a value rebuilt each time its repr().
                const keyed = call(opened.rest, CALLS.key);

                push([]);
                out += `{#key ${keyed}}`;
            } else if (opens('await')) {
                // The awaited expression is Python like any other, a coroutine
                // included, since the wrapper hands one back as a promise. What
                // follows it is a name the block declares, never an expression:
                // `{#await f() then row}`, or no name at all, `{#await f()
                // then}`, as Svelte takes it. The split is made at depth zero so
                // that `{#await f("then")}` is not cut inside its own string,
                // and only where what comes before is a whole expression, as
                // Svelte's own parser reads the longest one it can: `then` is a
                // name, and `{#await choice if then else other}` holds no
                // clause.
                const rest = opened.rest;
                const at = atTopLevel(
                    rest,
                    (i) => /^\s(?:then|catch)(?:\s|$)/.test(rest.slice(i)) && targetTree(rest.slice(0, i)) !== null
                );
                const awaited = at === -1 ? rest : rest.slice(0, at);
                const tail = at === -1 ? null : rest.slice(at).match(/^\s*(then|catch)(?:\s+([\s\S]*))?$/);

                // The promise is evaluated outside the block, so it is compiled
                // before the block's names exist: `{#await f(value) then value}`
                // reads the outer one. What `then` or `catch` receives is a
                // declaration like any other, a pattern with its defaults, and
                // the value is Python's own, as the block's names are read by
                // Python: a coroutine is still handed over as a promise, and
                // what it returns, a `Price` or the list itself, is not made
                // JavaScript's on the way. A group in parentheses is a tuple,
                // `then (n, s)`, as it is in an `{#each}` target.
                const promise = call(awaited, '', undefined, 'python');

                if (tail === null || !tail[2]?.trim()) {
                    push([]);
                    out += `{#await ${promise}${tail === null ? '' : ` ${tail[1]}`}}`;
                } else {
                    const opening = (names, generated, costly) => {
                        push(names, generated);
                        computing(costly);
                    };
                    const { pattern, consts } = destructured(tail[2], opening, call, true, refusePattern);

                    out += `{#await ${promise} ${tail[1]} ${pattern}}${consts}`;
                }
            } else if (opens('snippet')) {
                // A snippet declares names and holds no expression of its own:
                // it is passed through, and its body is walked like any other.
                //
                // Two scopes are touched, not one. Its parameters go into the
                // block, its own name into what encloses the block, and that name
                // outlives the block, which is the whole point of being able to
                // hand it to a child.
                const declares = trimmed.match(new RegExp(`^#snippet\\s+(${NAME})`, 'u'));

                if (declares) refuseCompilerName([declares[1]]);

                if (record && declares) {
                    const holder = chain.id();
                    record.set(holder, [...(record.get(holder) || []), pythonName(declares[1])]);
                }

                // **A parameter may carry a default, and a default is an
                // expression**, compiled where it stands like an argument given
                // to `{@render}`: `{#snippet row(value=True)}` hands Svelte
                // Python's `True`. Svelte takes a default, and a call in one.
                // And only the name is declared: `True` is no name of the
                // block.
                //
                // `push` goes *into* the function rather than after it, because
                // a default reads the parameters beside it: `(j, k = j)` is
                // ordinary JavaScript and Svelte compiles it as one.
                //
                // A snippet whose own scope binds its name is read under
                // another before it opens (`snippetParameters`): a parameter
                // of that name, a value the body declares, `{row = "ok"}`, or a
                // snippet the body declares, which the first walk recorded. A
                // declaration hid the snippet from its announcement, and a
                // snippet of the same name inside was announced in its place,
                // its arguments then crossing as a JavaScript snippet's.
                const serial = snippetCount++;
                const named = declares ? pythonName(declares[1]) : '';
                const opening = trimmed.indexOf('(');
                const closing = opening === -1 ? -1 : closingPair(trimmed, opening);
                const names =
                    closing === -1 ? [] : boundBy(arguments_(trimmed.slice(opening + 1, closing)), false, unpacker(refusePattern));
                const body = seed.bodies?.get(serial);
                const inner = [...(seed.locals?.get(body) ?? []), ...(seed.get(body) ?? [])];
                const identity = [...names, ...inner].some((one) => sameName(one, named)) ? `${SNIPPET_FRAME}identity_${serial}` : null;

                // A snippet never changes, so it is held as itself: held in a
                // derived, the body's read of it captured only its first value,
                // which Svelte warns about (`state_referenced_locally`).
                if (identity !== null) out += `{const ${identity} = ${named}}`;
                out += `{#snippet ${snippetParameters(
                    trimmed,
                    (names, aliases, costly, rereads) => {
                        push(names, aliases);
                        if (record) record.bodies.set(serial, chain.id());
                        parameters([...names, ...aliases], rereads);
                        computing(costly);
                    },
                    call,
                    refusePattern,
                    `${SNIPPET_FRAME}${serial}`,
                    identity
                )}`;
            } else if (opened !== null && BLOCKS.includes(opened.name) && opened.rest === '') {
                throw refuse(emptyBlock(trimmed, opened.name, said()));
            } else {
                throw refuse(unknownTag(trimmed, 'block', BLOCKS, said()));
            }
        } else if (trimmed.startsWith('/')) {
            declared(chain.memosAt());
            pop();
            out += markup.slice(index, end + 1);
        } else if (trimmed.startsWith(':')) {
            const clause = keyword(trimmed, ':');

            if (/^:else\s+if$/.test(trimmed)) throw refuse(emptyBlock(':else if', 'else if', said()));

            declared(chain.memosAt());

            // **A clause opens a branch, and a branch sees nothing of its
            // sibling.** The `row` of `{#each rows as row}` does not exist in
            // its `{:else}`, nor a declaration or a snippet written in the
            // `{#if}` branch in the `{:else}` one, so a script name of the same
            // spelling is the one read there.
            //
            // So the branch gets an id of its own, which is what the snippets
            // of the first pass are recorded under, and a scope holding those
            // and the names its clause binds.
            branch();

            const rebind = (names, generated = [], costly = []) => {
                declare(names, generated);
                computing(costly);
            };

            const elseIf = /^:else\s+if\s/.test(trimmed);
            const condition = elseIf ? call(trimmed.replace(/^:else\s+if\s/, ''), CALLS.truthy) : null;

            seeded();

            if (elseIf) {
                out += `{:else if ${condition}}`;
            } else if (clause !== null && ['then', 'catch'].includes(clause.name) && clause.rest.trim()) {
                const { pattern, consts } = destructured(clause.rest, rebind, call, true, refusePattern);

                out += `{:${clause.name} ${pattern}}${consts}`;
            } else if (clause !== null && CLAUSES.includes(clause.name)) {
                // `:else`, and `:then` or `:catch` that name nothing.
                out += markup.slice(index, end + 1);
            } else {
                throw refuse(unknownTag(trimmed, 'clause', CLAUSES, said()));
            }
        } else if (trimmed.startsWith('@')) {
            const written = keyword(trimmed, '@');
            const holds = (name) => written !== null && written.name === name && written.rest !== '';

            if (holds('html')) {
                // Python's text, but for the `TrustedHTML` a policy made
                // (`__brycomp_pybridge.html`).
                out += `{@html ${call(written.rest, CALLS.html)}}`;
            } else if (holds('render')) {
                // The snippet itself is a JavaScript function and stays one.
                // Its call is the last group of the expression (`renderedCall`),
                // and its arguments are split at depth zero, so a comma inside a
                // call or a literal stays put. Each argument is Python.
                //
                // What it is *given* depends on whose snippet it is. One a
                // Python markup declares reads its arguments as Python values.
                // Any other, a snippet a JavaScript parent gave, may be
                // JavaScript: its arguments cross as a prop's do, a float made a
                // number, None made `undefined` and a callable adapted.
                //
                // Whose it is is told by its name only when the name is one of
                // this markup's snippets. Anything else, `children`, an alias, an
                // attribute or a key, is decided at the render by the snippet
                // itself (`__brycomp_pybridge.snippet`): a parent written in Python
                // declared its own, which say so as they run. And a callee that
                // is not one of them is a Python expression, read as Python
                // reads it: `holder.fn` is an attribute, not a JavaScript
                // property, and a bare name is the one Python holds, which a
                // `from m import *` brings with no JavaScript variable of its
                // own.
                //
                // Svelte holds an argument's value until what it reads changes
                // when it calls something, and reads any other again at each
                // read of its parameter. Every argument here is the call of its
                // expression's function, so one that calls nothing
                // (`callsAnything`) is handed inside a getter, whose body Svelte
                // does not look into: `{@render card(source.value)}` held the
                // first `source.value` where Svelte reads the current one.
                const found = renderedCall(written.rest.trim());
                const head = found === null ? '' : found.head;
                const optional = /\?\.\s*$/.test(head);
                const spelled = head.replace(/\?\.\s*$/, '').trim();
                const callee = pythonName(spelled);
                const named = new RegExp(`^${SHORT_NAME}$`, 'u').test(spelled);
                const owns = [...snippets].filter((name) => chain.snippet(name));
                const rendered =
                    named && owns.some((one) => sameName(one, callee))
                        ? head.replace(spelled, callee)
                        : `__brycomp_pybridge.snippet(${call(spelled, '', undefined, 'python')}, [${owns.join(', ')}])${optional ? '?.' : ''}`;
                const given = (one) => {
                    if (!one.trim()) return one;

                    const read = call(one, '', undefined, 'python');

                    return callsAnything(one) ? read : `({ get value() { return ${read}; } }).value`;
                };

                // Svelte hands a snippet its arguments by position, and
                // `row(1, b=2)`, the call a `def row(a, b=1)` takes, was
                // compiled as the expression `(b=2)`, a syntax error. And it
                // refuses a spread (`render_tag_invalid_spread_argument`),
                // which `(*args)` was refused for in the same words.
                const listed = found === null ? [] : arguments_(found.args);
                const keyword = listed.find((one) => KEYWORD_ARGUMENT.test(one));
                const spread = listed.find((one) => one.trim().startsWith('*'));

                if (keyword !== undefined || spread !== undefined) {
                    throw refuse(
                        new SyntaxError(
                            `svelthon — \`${(keyword ?? spread).trim()}\` ${keyword === undefined ? 'unpacks its arguments' : 'names its argument'}` +
                                `${said()}: Svelte hands a snippet its arguments by position, so each goes in its parameter's place.`
                        )
                    );
                }

                out += found === null
                    ? markup.slice(index, end + 1)
                    : `{@render ${rendered}(${arguments_(found.args).map(given).join(', ')})}`;
            } else if (written !== null && written.name === 'debug') {
                // `{@debug}` takes names rather than an expression. The only
                // tag that stands alone, so it is the only one here that does
                // not ask for something after its keyword, and alone it is
                // Svelte's.
                //
                // Each name is read as the template reads it, by Python: as
                // Python spells it, `ﬁeld` being `field`, and through the reads
                // that follow a list or a dict changed in place, which the cell
                // under the name does not see. What Svelte's tag is handed is a
                // copy made at each read (`debugged`), so a change in place is
                // a new value to it, and it logs again, under the name the
                // author wrote: an inner block names each copy so, once.
                //
                // The names are what Svelte's grammar reads: one expression,
                // its items when it is a sequence, and each a name, grouped
                // or not, so `{@debug (rows)}` and `{@debug (a, b)}` name rows,
                // a and b.
                const names = arguments_(ungrouped(written.rest)).map(ungrouped);
                const named = [...new Set(names)];

                if (!written.rest.trim() || !names.every((one) => DECLARED_NAME.test(one))) {
                    out += debugHeld + markup.slice(index, end + 1);
                    debugHeld = '';
                    debugRun = null;
                } else {
                    const held = named.map(() => `${DEBUGGED}${debugCount++}`);
                    const block =
                        `{#if true}` +
                        named.map((one, at) => derivedTag(held[at], `__brycomp_pybridge.debugged(${call(one, '', undefined, 'python')})`)).join('') +
                        `{#if true}` +
                        named.map((one, at) => derivedTag(one, held[at])).join('') +
                        `{@debug ${names.join(', ')}}{/if}{/if}`;

                    // The block renders nothing, as the tag does, but Svelte
                    // trims the whitespace beside a tag that renders nothing
                    // and keeps the whitespace beside a block. So the block
                    // touches the next node, across the whitespace after the
                    // tag, or, at the end of what holds it, the one before,
                    // across the whitespace written: the whitespace is then
                    // where Svelte would have trimmed or kept it.
                    //
                    // In a run of tags Svelte reads the whitespace between them
                    // as texts side by side, each losing what starts it when the
                    // one before ends in whitespace, and that one is then left
                    // empty: so every other one stands, and two tags in a line
                    // of text leave two spaces. A block has to stand between two
                    // that stand or they would be one text. At either end of
                    // what holds the run none stands, and the blocks wait for
                    // the last tag.
                    SPACE_AT.lastIndex = end + 1;
                    const space = SPACE_AT.exec(markup)[0];
                    const next = end + 1 + space.length;
                    const closes = (at) =>
                        at >= markup.length || markup.startsWith('{/', at) || markup.startsWith('{:', at) || markup.startsWith('</', at);
                    const blocks = debugHeld + block;
                    const another = NAMED_DEBUG.test(markup.slice(next, next + 64));

                    debugHeld = '';

                    if (debugRun === null) {
                        let last = next;

                        // A tag left open ends the run, and the pass refuses it
                        // where it reaches it.
                        while (NAMED_DEBUG.test(markup.slice(last, last + 64))) {
                            const closed = closingBrace(markup, last);

                            if (closed === -1) break;
                            SPACE_AT.lastIndex = closed + 1;
                            last = SPACE_AT.lastIndex + SPACE_AT.exec(markup)[0].length;
                        }

                        debugRun = { waits: closes(last) || opensFragment(out), spaced: /\s$/.test(out) };
                    }

                    const stands = !debugRun.waits && space !== '' && !debugRun.spaced;

                    if (!debugRun.waits && space !== '') debugRun.spaced = !debugRun.spaced;

                    if (another) {
                        out += stands ? blocks + space : space;
                        debugHeld = stands ? '' : blocks;
                        end = next - 1;
                    } else {
                        debugRun = null;

                        if (closes(next)) {
                            let kept = 0;
                            while (kept < out.length && /\s/.test(out[out.length - 1 - kept])) kept += 1;
                            shiftMarks(out.length - kept, blocks.length);
                            out = out.slice(0, out.length - kept) + blocks + out.slice(out.length - kept);
                        } else {
                            out += stands ? blocks + space : space + blocks;
                            end = next - 1;
                        }
                    }
                }
            } else if (/^@const\s/.test(trimmed) && DECLARATION_KEYWORD.test(trimmed.slice(1))) {
                // Svelte 5's own spelling of a declaration in a block, which
                // the template rune replaces: said, rather than listed as a
                // tag nobody knows. Not a tag Svelthon takes, so not in `TAGS`.
                throw refuse(
                    new SyntaxError(
                        `svelthon — \`{${trimmed}}\` is Svelte's \`{@const}\`${said()}; ` +
                            `Svelthon writes ${declarationSpelled(trimmed.slice(1))}, ` +
                            `and \`{name => expression}\` for one that follows what it reads.`
                    )
                );
            } else if (DESTRUCTURING_KEYWORD.test(trimmed)) {
                throw refuse(destructuringKeyword(trimmed, said()));
            } else {
                throw refuse(unknownTag(trimmed, 'tag', TAGS, said()));
            }
        } else if (SPREAD(trimmed)) {
            throw refuse(spreadOutOfPlace(trimmed, said(), null));
        } else {
            if (DECLARATION_KEYWORD.test(trimmed)) throw refuse(declarationKeyword(trimmed, said()));
            if (DESTRUCTURING_KEYWORD.test(trimmed)) throw refuse(destructuringKeyword(trimmed, said()));

            const declared = declaration(inner);

            if (misdeclared(inner)) {
                throw refuse(
                    new SyntaxError(
                        `svelthon — \`{${trimmed}}\` is an assignment the template does not take${said()}: ` +
                            `a declaration binds one name to one expression, \`{name = expression}\`, ` +
                            `one per name, and a change to a name is a handler's.`
                    )
                );
            }

            if (declared) {
                // Compiled before the name it declares enters scope: a
                // declaration may read the block's names and the declarations
                // before it, never itself.
                const value = call(declared.expression, '', undefined, 'python');

                // A value the block declares is followed through what is
                // inside it (`__brycomp_pybridge.state`). Its first value, as
                // an assignment takes one, read inside a function: read in the
                // open, Svelte warned that it captured only the first value of
                // the names it reads (`state_referenced_locally`), under names
                // of the compiler's.
                out +=
                    declared.rune === 'state'
                        ? `{let ${declared.name} = $state.raw(__brycomp_pybridge.state((() => ${value})()))}`
                        : `{const ${declared.name} = $derived(${value})}`;

                if (record) {
                    const scope = chain.id();

                    record.locals.set(scope, [...(record.locals.get(scope) ?? []), declared.name]);
                }
                declare([declared.name]);

                // A derived runs its expression when it is read; a state cell
                // is read as it is held.
                if (declared.rune !== 'state') computing([declared.name]);

                if (declared.rune === 'state' && grouped.has(pythonName(declared.name))) {
                    out += `{const ${CELL}${declared.name} = {}}`;
                    declare([], [`${CELL}${declared.name}`]);
                }
            } else {
                out += `{${rendered(inner)}}`;
            }
        }

        keepLines(emitted, index, end);
        region = null;
        index = end + 1;
        chain.opened(out.length);
    }

    declared(chain.memosLeft());
    marks?.push(index, out.length);

    return edited();
}

// The source ranges of every Python expression a template holds, from the same
// scan the compiler runs, reporting positions instead of producing code.
//
// It exists for the editor: highlighting the Python inside `{…}` means knowing
// exactly where it is, and that is the hard half. Brace balance, quotes,
// interpolation inside an attribute value, and the difference between `{#if x}`
// (where only `x` is Python) and `{x}` are all already solved above, so this
// borrows the answer rather than guessing at it a second time.
// Takes a whole component, not just its template: it goes through overMarkup
// for the same reason the compiler does, so a dict literal in the `<script>` and
// the braces of a `<style>` are never mistaken for template expressions.
export function pythonRanges(content) {
    const ranges = [];
    let n = 0;

    overMarkup(content, (markup, offset) => {
        pythonExpressions(
            markup,
            () => `__brycomp_range_${n++}`,
            (from, to) => ranges.push({ from: offset + from, to: offset + to })
        );

        return markup;
    });

    return ranges.sort((a, b) => a.from - b.from);
}

// A component's `<script module>` block, found the way every other block in
// this file is found. What it *declares* is a JavaScript question and is
// answered in svelthon.js, where Svelte's own parser is at hand: see
// `moduleImports` there.

// The markup with its comments taken out, for every reading done on its text. A
// block or a declaration quoted inside `<!-- -->` is documentation: a
// `<script lang="py">` there turned a JavaScript component's expressions
// into Python, a `<script module>` there hid the real one's imports. Replaced by
// blanks rather than removed, so every offset still counts on the same string.
// A comment is one only in the markup: inside a `<script>`, a `<style>` or an
// expression, `'<!--'` is the author's text, and is left as written.
export const withoutComments = (content) => blanked(content, componentParts(content).comments.map(span));

// `content` with each of `spans`, in order, blanked.
const blanked = (content, spans) => {
    let out = '';
    let cut = 0;

    for (const [from, to] of spans) {
        out += content.slice(cut, from) + blank(content.slice(from, to));
        cut = to;
    }

    return out + content.slice(cut);
};

const span = (one) => [one.index, one.index + one.text.length];

// The markup alone, for a reading of what only the markup holds: an option, a
// directive. The comments go, and so do the bodies of scripts and styles, whose
// `'<svelte:options …>'` is a string, blanked like the rest so offsets hold.
//
// And a tag quoted in an attribute or an expression, `title='<svelte:options …>'`,
// is text: a quoted string holding a `<`, inside a tag or a `{…}`, is blanked.
// A real option's value never holds one.
const blank = (text) => text.replace(/[^\n]/g, ' ');
const QUOTED_TAG = /"[^"]*<[^"]*"|'[^']*<[^']*'/g;

// Each script's and style's body blanked, its tags kept as written.
export const blankBodies = (content) => blanked(content, componentParts(content).blocks.map((one) => one.body));

// Every expression's content blanked, its braces kept, found as Svelte finds
// it: a `{` opens one wherever it stands, and its end is the brace that closes
// it, strings and nested braces stepped over (`closingBrace`). A tag spelled in
// a template literal, `` {`<svelte:options customElement="x" />`} ``, or in an
// expression holding a dict, is text, where the walk below read it as a tag:
// the component was compiled as a custom element and its props made bindable.
const blankExpressions = (text) => {
    let out = '';
    let at = 0;

    for (let open = text.indexOf('{'); open !== -1; open = text.indexOf('{', at)) {
        const close = closingBrace(text, open);

        if (close === -1) break;

        out += text.slice(at, open + 1) + blank(text.slice(open + 1, close)) + '}';
        at = close + 1;
    }

    return out + text.slice(at);
};

export const markupOnly = (content) =>
    blankExpressions(blankBodies(withoutComments(content)))
        .replace(
            /<\p{ID_Start}[^\s/>]*(?:\s+[^\s=/>"']+(?:\s*=\s*(?:"[^"]*"|'[^']*'|\{[^{}]*\}|[^\s>"']+))?)*\s*\/?>|\{[^{}]*\}/gu,
            (found) => found.replace(QUOTED_TAG, blank)
        );

// Found among the component's own blocks, as the Python block is: a `<script
// module>` quoted in a stylesheet, an expression or a comment is not the module.
const declaresModule = (text) => {
    const attributes = attributesOf(text);
    return attributes.has('module') || attributes.get('context') === 'module';
};

// The whole element, attributes included: `lang="ts"` says how its content
// parses.
export function moduleScript(content) {
    return componentScript(content, declaresModule)?.text ?? null;
}

// Where the body of the `<script module>` begins, past its tag's `>`, or -1.
export function moduleScriptStart(content) {
    return componentScript(content, declaresModule)?.body[0] ?? -1;
}

// Where its element begins, which `moduleScript` reads from.
export function moduleScriptIndex(content) {
    return componentScript(content, declaresModule)?.index ?? -1;
}



// The hidden Python functions a template needs, one per distinct expression.
// Appended to the component's own Python, never prepended, so the author's line
// numbers stay true.
//
// `lines`, when given, receives the file line each function stands for, in the
// same order as `defs`: an error raised inside one is reported at the markup
// that wrote it. An expression written twice is two functions, one per place,
// since a function shared by two places can report only one of them: the
// second `{1 / divisor}` failing was reported at the first, never run.
// `lines` and `columns` receive, per function, where its expression is written
// in the file: the table an error is placed with, at compile time and at run
// time.
export function collector(defs, lines, columns, texts) {
    const seen = new Map();

    return (written, wrapper, args, assign = false, line, kind = '', column, late = false) => {
        // Every expression the template holds comes through here, read or
        // written, so this is where a Python comment leaves it: once, for all
        // of them. What is left is the code, and a comment has nothing to say
        // to an assignment or to a closing parenthesis.
        const expression = uncomment(written).trim();
        // In the template the expression sits between braces, where Python
        // lets it run over several lines. Both functions below hold it between
        // parentheses, which give that back and change nothing else, a target
        // included.
        const key = `${assign ? 'set' : kind || 'get'}|${late}|${wrapper}|${args.join(',')}|${line}:${column}|${expression}`;
        if (seen.has(key)) return seen.get(key);

        // Every kind keeps the `__brycomp_expr_` prefix: it is what makes the generated
        // wrapper evaluate them the way a template expression is evaluated. The
        // part after it is what the compiler reads the kind from: `lazy_` and
        // `py_`, whose value stays Python, and `child_`, a prop a Python child
        // is handed, its Python value with None the absence it is to Svelte.
        // And a `_late` at its end, whose parameters arrive as functions and
        // are read by a call (`call`).
        const infix = assign
            ? 'set_'
            : kind === 'lazy'
              ? 'lazy_'
              : kind === 'python'
                ? 'py_'
                : kind === 'scalar' || kind === 'selection' || kind === 'choice' || kind === 'child'
                  ? `${kind}_`
                  : '';
        const name = `__brycomp_expr_${infix}${defs.length}${late ? '_late' : ''}`;
        seen.set(key, name);
        lines?.push(line);
        columns?.push(column);
        // And its text, which an error quotes as written (`pythonError`): out
        // of the pair the functions below hold it in, `{#if a = 5}` was quoted
        // `(a = 5)`.
        texts?.push(expression);

        if (assign === 'call') {
            // The write half of a function binding, `bind:value={get, put}`:
            // the value handed to the function, as Svelte hands it, and what
            // it answers handed back, where a coroutine is started as a
            // handler's is: an `async def put` was called and never ran.
            defs.push(`def ${name}(${[BOUND_VALUE, ...args].join(', ')}):\n    return (${expression})(${BOUND_VALUE})`);
        } else if (assign) {
            // A module name assigned inside a function is local unless declared
            // by Python's rule, and the binding would otherwise write into a
            // frame nobody reads. A block's own name is already a parameter.
            // `(amount)` is the name `amount`, parentheses being grouping alone.
            const named = bareName(expression);
            const bare = named !== null && !args.some((one) => pythonName(one) === named);

            // On the line after the `def`, as every expression is, which is
            // where its line in the markup is read from (`placeLines`).
            defs.push(
                `def ${name}(${[BOUND_VALUE, ...args].join(', ')}):\n` +
                    `    ${bare ? `global ${named}; ` : ''}(${expression}) = ${BOUND_VALUE}`
            );
        } else {
            // A comma at the top level gets its own parentheses inside the
            // wrapper's: `{a, b}` is the tuple Python reads, one argument and
            // not two. So does a name followed by `=`, which the wrapper's call
            // would read as a keyword argument: `{#if a = 5}` is refused by
            // Python, as `if a = 5:` is, where it ran and failed at mounting.
            const held =
                wrapper &&
                (atTopLevel(expression, (i) => expression[i] === ',') !== -1 ||
                    /^[\p{L}\p{Nl}_][\p{L}\p{N}_]*\s*=(?!=)/u.test(expression));

            defs.push(
                `def ${name}(${args.join(', ')}):\n    return ${wrapper || ''}(${held ? `(${expression})` : expression})`
            );
        }

        return name;
    };
}

// Whether the brace at `at` found no end because a Python comment on its line
// took the closing one with it: `{name  # the name}`. A comment runs to the end
// of its line.
function swallowed(markup, at) {
    const newline = markup.indexOf('\n', at);
    const line = markup.slice(at + 1, newline === -1 ? markup.length : newline);

    for (let i = 0; i < line.length; i++) {
        if (line[i] === '#') return line.includes('}', i);

        const step = atomic(line, i);
        if (step > 0) i += step - 1;
    }

    return false;
}

const swallowedBrace = (at) =>
    new SyntaxError(
        `svelthon — a Python comment runs to the end of its line, and this one takes ` +
            `the closing \`}\` with it${at}; put the \`}\` on the next line.`
    );

const unclosedBrace = (at) =>
    new SyntaxError(`svelthon — this \`{\` opens an expression that no \`}\` closes${at}.`);

// The text without its Python comments, strings left whole.
function uncomment(text) {
    return replaceLiterals(text, (literal) => (literal[0] === '#' ? '' : literal));
}

