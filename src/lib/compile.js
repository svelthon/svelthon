// Build-time half of Svelthon, `svelthon/compile`: run Brython's compiler under
// Node and split the result in two: a plain ES module holding the generated
// code, and a Svelte component script that wires it to runes.
//
// A component's script is one part of what the preprocessor (`python()` in
// svelthon.js) makes of its file: that one also rewrites the markup, and lays
// in the `<script module>` what the script relies on, the questions the runtime
// asks of Svelte and the getters of that script's names. A page that compiles
// its own components does all three.

// The engine first, which Bryntime loads started: static imports run in the
// order written, so everything below finds it started.
import 'bryntime';
import { INJECTED } from './injected.js';
import { CALLS } from './template-names.js';
import {
    compile as compileCommon,
    atomic,
    refuse,
    pythonName,
    jsLocal,
    jsNameBindings,
    NS,
    runtimeAliases,
    namespaceObject,
    NEXT_VALUE,
    bump,
    stateCell,
    stateBinding,
    walkScoped,
    symbolTable,
    scopeIn,
    isGlobalScope,
    nameOwner,
    moduleBinds,
    builtinIn,
    globalReads,
    children,
    declaredExports,
    exportChecks,
    unboundRefusals,
    moduleExports,
    liveExportLines,
    moduleLoad,
    PY_NAME,
    BODIES,
    EXPR_PREFIX,
    JS_RESERVED,
    COMPILER_PREFIX,
    refuseHostWords,
    refuseReserved,
    declaredJsImports,
    continuedLines,
    takeImportJs,
    jsImportLine,
    moduleImports,
    templateDots
} from 'brycomp';

const $B = globalThis.__BRYTHON__;

// What a reactive module declares its `store` object under, the name it
// exports it by being one the module's own names may take.
const STORE_FACADE = '__brycomp_store';

// `:=` in the markup writes a name of the component in a handler's `lambda`
// alone, which the markup pass has rewritten by then (`walrus`). Anywhere else
// Python binds the name in the function the expression compiles to, or in a
// `lambda` inside it, and the write dies with the call: `{(n := 1)}` showed 1
// and left the component's `n` as it was. A name of the module so written is
// refused at the markup that wrote it. One of the block's own, a parameter of
// the function, binds as CPython binds it, a `lambda`'s parameter is its own,
// and a temporary handed to a call is one by its form, as in a handler.
function refuseTemplateWalrus(ast, table, source, ranges) {
    const names = moduleBinds(table);

    for (const def of ast.body) {
        if (!(def instanceof $B.ast.FunctionDef) || !def.name.startsWith(EXPR_PREFIX) || def.name.startsWith(`${EXPR_PREFIX}set_`)) continue;

        const walked = new WeakSet();
        const visit = (node, own) => {
            if (node === null || typeof node !== 'object' || walked.has(node)) return;
            walked.add(node);
            if (Array.isArray(node)) return node.forEach((one) => visit(one, own));

            if (node instanceof $B.ast.Lambda) {
                const params = [...node.args.posonlyargs, ...node.args.args, ...node.args.kwonlyargs, node.args.vararg, node.args.kwarg];

                visit(node.args.defaults, own);
                visit(node.args.kw_defaults, own);
                visit(node.body, new Set([...own, ...params.filter(Boolean).map((one) => one.arg)]));
                return;
            }

            // The wrapper the markup pass puts around the expression,
            // `__brycomp_text(…)`, is the compiler's call and not the author's: its
            // argument is the expression itself.
            const authors = node instanceof $B.ast.Call && !(node.func instanceof $B.ast.Name && COMPILER_PREFIX.test(node.func.id));

            if (authors) {
                visit(node.func, own);
                for (const one of node.args) visit(one instanceof $B.ast.NamedExpr ? one.value : one, own);
                visit(node.keywords, own);
                return;
            }

            if (node instanceof $B.ast.NamedExpr && names.has(node.target.id) && !own.has(node.target.id)) {
                const range = ranges.find(([from, to]) => node.lineno >= from && node.lineno <= to);
                const [line, column] = range === undefined ? [undefined, undefined] : [range[2], range[3]];
                const at = line === undefined ? '' : ` (${source}:${line}:${column + 1})`;
                const name = node.target.id;

                throw refuse(
                    `svelthon — \`${name} := …\` in the markup writes the component's \`${name}\` only in a ` +
                        `handler's \`lambda\`, \`onclick={lambda: (${name} := …)}\`, run on an event${at}. ` +
                        `Here the expression runs while the page renders, which must not write state, and ` +
                        `Python would bind a \`${name}\` of its own that dies with it.`,
                    source,
                    line,
                    column
                );
            }

            // A node's `$parent` leads back up to the module, the script's own
            // walruses among it.
            for (const key of Object.keys(node)) {
                if (!key.startsWith('$') && (key !== 'target' || !(node instanceof $B.ast.NamedExpr))) visit(node[key], own);
            }
        };

        visit(def.body, new Set(def.args.args.map((one) => one.arg)));
    }
}

// A module's namespace is read and never written through its doors, as the
// bridge makes them at run time (`host.readOnlyNamespace`): what each name is,
// a cell, a key of a store, a prop, is decided from the text, and a write
// through `globals()`, `vars()` or `locals()` at the module's level binds or
// removes a name the text does not show. Refused at its line, a key written or
// deleted and a method that writes, where the name is the builtin, which no
// scope binds (`builtinIn`): a parameter named `globals`, or a `vars` the
// author defined, is the author's, and was refused. What reaches a door by an
// attribute, a function's `__globals__`, a frame's `f_globals`,
// `builtins.globals()`, is an object the text cannot tell, and is refused as it
// is written, at run time. A read, `[k]`, `get`, `in`, a walk, and a door
// handed to a function, which can only read it, stay.
const NAMESPACE_WRITES = new Set(['pop', 'popitem', 'update', 'setdefault', 'clear', '__setitem__', '__delitem__']);

// A JavaScript import written through the namespace, by the markup's `:=` or
// the script's (`__brycomp_assign`), refused at its line as `global` then `=`
// is (`refuseBoundImports`): Python reads it and never binds it, and the
// markup's wrote the namespace JavaScript reads it from.
function refuseImportWrites(tree, jsImported, source, ranges, lineOffset) {
    const imported = new Set(jsImported.map(pythonName));

    walkScoped(tree.body, (node) => {
        const [first] = node instanceof $B.ast.Call && node.func instanceof $B.ast.Name && node.func.id === CALLS.assign ? node.args : [];

        if (!(first instanceof $B.ast.Constant) || !imported.has(first.value)) return;

        const range = ranges.find(([from, to]) => node.lineno >= from && node.lineno <= to);
        const [line, column] = range === undefined ? [node.lineno + lineOffset, undefined] : [range[2], range[3]];

        throw refuse(
            `svelthon — \`${first.value}\` is a JavaScript import, which Python reads and never binds, as JavaScript never ` +
                `assigns one (${source}:${line}${column === undefined ? '' : `:${column + 1}`})`,
            source,
            line,
            column
        );
    });
}

function refuseNamespaceWrites(tree, table, source, ranges, lineOffset) {
    const ast = $B.ast;
    const builtin = builtinIn(table, moduleBinds(table));
    const literal = (node) => (node instanceof ast.Constant && typeof node.value === 'string' ? node.value : null);
    const door = (node, scope) => {
        if (!(node instanceof ast.Call) || node.args.length > 0 || node.keywords.length > 0 || !(node.func instanceof ast.Name)) return null;

        const { id } = node.func;

        return (id === 'globals' || (scope === null && (id === 'vars' || id === 'locals'))) && builtin(id, scope) ? `${id}()` : null;
    };
    // `door.update(…)`, or as the markup spells it, `__brycomp_getattr(door, "update")(…)`.
    const method = (node, scope) => {
        if (!(node instanceof ast.Call)) return null;

        const { func } = node;
        const [opened, name] =
            func instanceof ast.Attribute
                ? [func.value, func.attr]
                : func instanceof ast.Call && func.func instanceof ast.Name && func.func.id === RUNTIME.readAttr && func.args.length === 2
                  ? [func.args[0], literal(func.args[1])]
                  : [null, null];
        const found = NAMESPACE_WRITES.has(name) ? door(opened, scope) : null;

        return found === null ? null : `${found}.${name}(…)`;
    };
    // The line of the markup an expression was written at, or of the script.
    const at = (node) => {
        const range = ranges.find(([from, to]) => node.lineno >= from && node.lineno <= to);

        return range === undefined ? [node.lineno + lineOffset, undefined] : [range[2], range[3]];
    };

    walkScoped(tree.body, (node, scope) => {
        const written = node instanceof ast.Subscript && !(node.ctx instanceof ast.Load) ? door(node.value, scope) : null;
        const spelling = written === null ? method(node, scope) : node.ctx instanceof ast.Del ? `del ${written}[…]` : `${written}[…] = …`;

        if (spelling === null) return;

        const [line, column] = at(node);
        const where = line === undefined ? '' : ` (${source}:${line}${column === undefined ? '' : `:${column + 1}`})`;

        throw refuse(
            `svelthon — \`${spelling}\` writes the module's namespace, which its doors read and never write${where}: ` +
                `a name is bound by assigning it in the module's text, \`name = …\`, and names made by ` +
                `computation are the keys of a dict of your own.`,
            source,
            line,
            column
        );
    });
}


// The props the component writes besides the default its annotation declares
// (`annotatedAt`), or changes a part of, wherever it does: Svelte's question
// (`PROPS_IS_UPDATED`), which holds such a prop in a derived of its parent's
// getter, where it reads again at each read the getter of one it never
// writes. Read off the tree, each name where Python resolves it: a write the
// module makes, or a function that declares the name `global`, a part
// written, `ticket.x = 1` or `ticket[0] = 1`, and the markup's `:=`, which
// writes through `__brycomp_assign`. The module's namespace writes nothing
// (`refuseNamespaceWrites`), but a part of what it reads at a key may be
// written, `globals()["ticket"]["label"] = 1`, a part of that prop.
const NAMESPACE_READS = new Set(['get', 'keys', 'values', 'items', 'copy', '__contains__', '__getitem__']);

// The calls of `globals()` that are the builtin, where Python finds it, which
// no scope binds (`builtinIn`): one of a `globals` the author defined, or a
// parameter of that name, is theirs, and what it reads at a key no prop.
function builtinGlobals(table, body) {
    const ast = $B.ast;
    const builtin = builtinIn(table, moduleBinds(table));
    const calls = new Set();

    walkScoped(body, (node, scope) => {
        if (node instanceof ast.Call && node.func instanceof ast.Name && node.func.id === 'globals' && node.args.length === 0 && builtin('globals', scope)) {
            calls.add(node);
        }
    });

    return calls;
}

function writtenProps(table, body, props, annotatedAt) {
    const written = new Set();

    if (props.length === 0) return written;

    const ast = $B.ast;
    const wanted = new Set(props);
    const scopes =[ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.Lambda, ast.ListComp, ast.SetComp, ast.DictComp, ast.GeneratorExp];
    const doors = builtinGlobals(table, body);
    const namespace = (node) => doors.has(node);
    const literal = (node) => (node instanceof ast.Constant && typeof node.value === 'string' ? node.value : null);
    const LOOKUPS = ['get', '__getitem__', 'setdefault'];
    // `globals().get("ticket")`, or as the template spells it,
    // `__brycomp_getattr(globals(), "get")("ticket")`.
    const lookedUp = (node) =>
        node instanceof ast.Call &&
        ((node.func instanceof ast.Attribute && namespace(node.func.value) && LOOKUPS.includes(node.func.attr)) ||
            (node.func instanceof ast.Call && node.func.func instanceof ast.Name && node.func.func.id === RUNTIME.readAttr && namespace(node.func.args[0]) && LOOKUPS.includes(literal(node.func.args[1]))));
    // What a target writes into: its root name, or the key `globals()` reads it
    // at (`through`), `globals()["ticket"]["label"] = …` or
    // `globals().get("ticket")[…]`, where the walk stopped at the call and took
    // it for no prop: the page read the parent's new object again, beside a
    // derived of the old one, and the click wrote into the new one.
    const rootOf = (node) => {
        let one = node;

        while (one instanceof ast.Attribute || one instanceof ast.Subscript) {
            if (one instanceof ast.Subscript && namespace(one.value)) return { name: literal(one.slice), through: true };
            one = one.value;
        }

        if (lookedUp(one)) return { name: literal(one.args[0]), through: true };

        return { name: one instanceof ast.Name ? one.id : null, through: false };
    };
    const all = () => props.forEach((one) => written.add(one));
    const visit = (node, block) => {
        if (Array.isArray(node)) return node.forEach((one) => visit(one, block));
        if (node === null || typeof node !== 'object' || !Array.isArray(node.constructor?._fields)) return;

        const inner = scopes.some((kind) => node instanceof kind) ? (table.blockOf(node) ?? block) : block;
        const stored = node.ctx !== undefined && !(node.ctx instanceof ast.Load);
        const { name, through } = stored ? (node instanceof ast.Name ? { name: node.id, through: false } : rootOf(node)) : { name: null, through: false };

        // What the namespace reads at a key, or a method it reads, writes no prop.
        if (node instanceof ast.Subscript && namespace(node.value)) return visit(node.slice, inner);
        if (node instanceof ast.Attribute && namespace(node.value)) return;

        // A name a statement binds by its text, not by a target: `def`,
        // `class`, `import … as`, `except … as`, which deletes it as it ends,
        // and a capture of `match`, written where they bind it. A star import
        // may bring any name.
        const boundByText =
            node instanceof ast.FunctionDef || node instanceof ast.AsyncFunctionDef || node instanceof ast.ClassDef
                ? node.name
                : node instanceof ast.alias
                  ? (node.asname ?? node.name.split('.')[0])
                  : node instanceof ast.ExceptHandler || node instanceof ast.MatchAs || node instanceof ast.MatchStar
                    ? node.name
                    : node instanceof ast.MatchMapping
                      ? node.rest
                      : null;

        if (boundByText === '*') all();
        else if (wanted.has(boundByText) && (block === table.top || isGlobalScope(scopeIn(block, boundByText)))) written.add(boundByText);

        // A part written at a key no text says, `globals()[key]["label"] = …`,
        // may be any prop's.
        if (through && name === null) all();

        if (wanted.has(name) && (through || block === table.top || isGlobalScope(scopeIn(block, name)))) written.add(name);

        if (node instanceof ast.Call && node.func instanceof ast.Name && node.func.id === CALLS.assign && wanted.has(node.args[0]?.value)) {
            written.add(node.args[0].value);
        }

        // The annotation's own line declares the default, and writes nothing
        // of the child's.
        if (node instanceof ast.AnnAssign && node.target instanceof ast.Name && (node.value == null || annotatedAt[node.target.id] === node.lineno)) {
            return visit([node.annotation, node.value], inner);
        }

        // What a definition evaluates as it runs, its defaults, its decorators
        // and its bases, is read where it is defined, as Python evaluates it;
        // the rest in its own scope. Read in the function's, a `:=` in a default
        // wrote no prop, and the page refused it as read-only.
        if (inner !== block && (node instanceof ast.FunctionDef || node instanceof ast.AsyncFunctionDef || node instanceof ast.Lambda || node instanceof ast.ClassDef)) {
            const definedBy = (field) => ['decorator_list', 'bases', 'keywords'].includes(field);

            for (const field of node.constructor._fields) {
                if (definedBy(field)) visit(node[field], block);
                else if (field === 'args' && node.args instanceof ast.arguments) {
                    for (const part of node.args.constructor._fields) visit(node.args[part], part === 'defaults' || part === 'kw_defaults' ? block : inner);
                } else visit(node[field], inner);
            }

            return;
        }

        for (const field of node.constructor._fields) visit(node[field], inner);
    };

    visit(body, table.top);

    return written;
}

// What the star imports of a module bring, `from handlers import *`: the names
// each module it reads publishes (`starNames`), or null once one of them is
// not known.
function broughtByStars(body, starNames) {
    const brought = new Set();
    const walk = (statements) => {
        for (const node of statements ?? []) {
            if (node instanceof $B.ast.ImportFrom && node.names.some((one) => one.name === '*')) {
                const names = starNames?.(node.module ?? '', node.level ?? 0) ?? null;

                if (names === null) return false;
                for (const one of names) brought.add(one);
            }

            for (const field of ['body', 'orelse', 'finalbody']) {
                if (!(node instanceof $B.ast.FunctionDef || node instanceof $B.ast.AsyncFunctionDef || node instanceof $B.ast.ClassDef) && walk(node[field]) === false) {
                    return false;
                }
            }

            for (const one of [...(node.handlers ?? []), ...(node.cases ?? [])]) if (walk(one.body) === false) return false;
        }

        return true;
    };

    return walk(body) ? brought : null;
}

// What `from m import *` takes of a module, by its text, as Python takes it:
// the `__all__` it holds once it has run, as the module's compile reads it
// (Brycomp's `declaredExports`), which runs the statements of its own level
// written with literals; or else every name its own level binds, a name
// deleted no longer, and what its own star imports bring (`starNames`), that
// does not begin with `_`, the branch a literal condition takes read as
// CPython runs it. Null when that is not told without running it: an
// `__all__` that compile refuses or does not take for a list, a name deleted
// in any other block, the names `__js__` binds, a star import not known, or
// text that does not parse.
function publishedNames(text, starNames = () => null) {
    let tree;

    try {
        tree = $B._PyPegen.run_parser(new $B.Parser(text, '<star>', 'file'));
    } catch {
        return null;
    }

    const ast = $B.ast;
    const found = (node, wanted, inner = true) => {
        if (Array.isArray(node)) return node.some((one) => found(one, wanted, inner));
        if (node === null || typeof node !== 'object' || !Array.isArray(node.constructor?._fields)) return false;
        if (wanted(node)) return true;
        if (!inner && (node instanceof ast.FunctionDef || node instanceof ast.AsyncFunctionDef || node instanceof ast.ClassDef || node instanceof ast.Lambda)) {
            return false;
        }
        return node.constructor._fields.some((field) => found(node[field], wanted, inner));
    };

    // An annotation alone, `POST: object`, binds nothing, as CPython runs it,
    // in a block of the module's level too: taken for a binding, a method the
    // module has not was exported, and `__all__: list[str]` taken for an
    // `__all__`. Left out of every statement read here.
    const bare = (body) =>
        body.filter((node) => {
            if (node instanceof ast.AnnAssign && node.value == null) return false;
            if (node instanceof ast.FunctionDef || node instanceof ast.AsyncFunctionDef || node instanceof ast.ClassDef) return true;
            for (const field of ['body', 'orelse', 'finalbody']) if (Array.isArray(node[field])) node[field] = bare(node[field]);
            for (const one of [...(node.handlers ?? []), ...(node.cases ?? [])]) one.body = bare(one.body);

            return true;
        });

    tree.body = bare(tree.body);

    const names = new Set();
    let known = true;
    // Whether the module holds an `__all__` once it has run is told, where an
    // exception named so, which its handler's end unbinds, leaves it open.
    let allKnown = true;
    // The names a `del` unbinds, among others, `del POST, (PUT, [PATCH])`.
    const deleted = (target) =>
        target instanceof ast.Name ? [target.id] : target instanceof ast.Tuple || target instanceof ast.List ? target.elts.flatMap(deleted) : [];
    // `if False:` binds and deletes nothing: taken for a block not known, a
    // deletion in it published every method.
    const taken = (body) =>
        body.flatMap((node) => (node instanceof ast.If && node.test instanceof ast.Constant ? taken($B.$bool(node.test.value) ? node.body : node.orelse) : [node]));
    // What binds `__all__` at the module's level, by any form: `surface`
    // leaves it out of the names it binds, a directive.
    const bindsAll = (one) =>
        (one instanceof ast.Name && one.id === '__all__' && one.ctx instanceof ast.Store) ||
        (one instanceof ast.alias && (one.asname ?? one.name.split('.')[0]) === '__all__') ||
        ([ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef, ast.MatchAs, ast.MatchStar].some((kind) => one instanceof kind) && one.name === '__all__') ||
        (one instanceof ast.MatchMapping && one.rest === '__all__');

    // The branches taken, the compile's reading too (`declaredExports`):
    // handed the whole tree, it refused a deletion a branch never taken holds.
    tree.body = taken(tree.body);

    for (const node of tree.body) {
        if (node instanceof ast.ImportFrom && node.names.some((one) => one.name === '*')) {
            const brought = starNames(node.module ?? '', node.level ?? 0);

            if (brought === null) known = false;
            else for (const one of brought) names.add(one);
        } else if (node instanceof ast.Delete) {
            for (const one of node.targets.flatMap(deleted)) names.delete(one);
        } else {
            // A name `except … as` binds, which Python unbinds as its handler
            // ends, taken off the handler before `surface` reads it as one:
            // bound by nothing else, none after it; bound before or by the
            // statement too, maybe so no longer, not told without running it.
            const aliases = [];

            found(
                node,
                (one) => {
                    if (one instanceof ast.ExceptHandler && one.name) aliases.push(one.name);
                    if (one instanceof ast.ExceptHandler) one.name = null;
                    return false;
                },
                false
            );

            const { bound, starred } = surface([node]);

            if (starred || found(node, (one) => one instanceof ast.Delete && one.targets.flatMap(deleted).length > 0, false)) known = false;
            if (aliases.some((one) => names.has(one) || bound.includes(one))) known = false;
            if (aliases.includes('__all__')) allKnown = false;
            for (const one of bound) names.add(one);
            if (found(node, bindsAll, false)) names.add('__all__');
        }
    }

    // One it holds once it has run, as CPython asks it, whatever else is not
    // known, a function's `global __all__` maybe binding one: one only read,
    // or deleted, is none. Any mention was taken for one, and a 405 allowed
    // eight methods. And none told where an exception named `__all__` may have
    // unbound it: read off the one before, a 405 refused a method the module
    // publishes.
    if (!allKnown) return null;
    if (names.has('__all__') || found(tree.body, (one) => one instanceof ast.Global && one.names.includes('__all__'))) {
        try {
            const declaration = declaredExports(HOST, tree, symbolTable(tree, '<star>'), '<star>', 0, text);

            return declaration === null ? null : new Set(declaration.names);
        } catch {
            return null;
        }
    }
    if (!known) return null;

    // Read off the tree, its own level's: `surface` leaves `__js__` out of the
    // names it binds, and the names it binds out with it.
    if (found(tree.body, (one) => one instanceof ast.Name && one.id === '__js__' && !(one.ctx instanceof ast.Load), false)) return null;

    return new Set([...names].filter((one) => !one.startsWith('_')));
}

// What the module reads as globals and nothing gives it: no statement binds it,
// and it is no builtin, no name Svelthon publishes, none of the compiler's and
// none JavaScript forbids. Asked of the builtins' own names: `constructor` is on
// their prototype, and no builtin.
//
// Read by its name or at its key, `globals().get("x")`, which no read by its
// name gave a cell: the page kept what it first read.
function unboundReads(table, taken, body) {
    const binds = moduleBinds(table);

    return [...new Set([...globalReads(table), ...namespaceKeys(table, body).read])].filter(
        (name) =>
            IDENTIFIER.test(name) &&
            !binds.has(name) &&
            !taken.has(name) &&
            !Object.hasOwn($B.builtins, name) &&
            !INJECTED.some((one) => one.name === name) &&
            !COMPILER_PREFIX.test(name) &&
            !JS_RESERVED.has(name)
    );
}

const IDENTIFIER = /^[\p{ID_Start}_][\p{ID_Continue}]*$/u;

// The keys a module reads through `globals()` where its text names them,
// `globals()["x"]`, `globals().get("x")` and `"x" in globals()`, which it
// writes nothing through (`refuseNamespaceWrites`). A method the template
// reads off it is `__brycomp_getattr(globals(), "get")`, its dot rewritten
// (`templateDots`).
function namespaceKeys(table, body) {
    const ast = $B.ast;
    const read = new Set();
    const doors = builtinGlobals(table, body);
    const namespace = (node) => doors.has(node);
    const literal = (node) => (node instanceof ast.Constant && typeof node.value === 'string' ? node.value : null);
    const owner = (func) => (func instanceof ast.Attribute ? func.value : func instanceof ast.Call && func.func instanceof ast.Name && func.func.id === RUNTIME.readAttr ? func.args[0] : null);
    const method = (func) => (func instanceof ast.Attribute ? func.attr : literal(func.args[1]));
    const visit = (node) => {
        if (Array.isArray(node)) return node.forEach(visit);
        if (node === null || typeof node !== 'object' || !Array.isArray(node.constructor?._fields)) return;

        if (node instanceof ast.Subscript && namespace(node.value)) {
            if (literal(node.slice) !== null) read.add(literal(node.slice));
        } else if (node instanceof ast.Call && namespace(owner(node.func)) && NAMESPACE_READS.has(method(node.func))) {
            if (literal(node.args[0]) !== null) read.add(literal(node.args[0]));
        } else if (node instanceof ast.Compare && literal(node.left) !== null && node.comparators.some(namespace)) {
            read.add(literal(node.left));
        }

        for (const field of node.constructor._fields) visit(node[field]);
    };

    visit(body);

    return { read };
}

// `x => expr`, the derived, written the way the state beside it is written.
//
// `count = 0` is state and `doubled => count * 2` is derived: one character
// apart, and that character is exactly "recomputed when something changes".
// Naming is not required for state, a bare assignment already says it, so it
// is not required here either, which is the whole argument for an operator
// rather than a word.
//
// It also reads as JavaScript's arrow, which is what a derived is: an
// expression that is re-evaluated rather than a value that was computed once.
//
// `=>` is a SyntaxError in Python, so no valid source can contain one
// outside a string or a comment, so the rewrite has no ambiguity to resolve. It
// becomes `x = derived(lambda: expr)` **on the same line**: `derived` is already
// injected as the identity, `surface()` reads the call off the AST, and the
// emission already calls whatever the namespace holds.
//
// Only the expression form. A derivation that needs statements keeps `@derived`,
// which is the counterpart of Svelte's own `$derived.by`: the same split their
// runes make, and the one Python already makes between `lambda` and `def`.
// Where a trailing comment starts, or -1, by `atomic`'s reading: a `#` inside a
// string is not a comment.
//
// The dialect's signs each take the rest of the line, `(\S[\s\S]*)$`, and the
// rewrite wraps what they took in parentheses, so a trailing comment is cut
// first, or its `#` would comment out the closing one. Everything Python's own
// syntax carries accepts a trailing comment, and so does every sign of ours.
function commentAt(line) {
    for (let i = 0; i < line.length; i++) {
        if (line[i] === '#') return i;

        // A string, which runs to the end of the line when it is not closed on it.
        const skip = atomic(line, i);
        if (skip > 0) i += skip - 1;
    }

    return -1;
}

// A line without its trailing comment.
function uncommented(line) {
    const cut = commentAt(line);

    return cut === -1 ? line : line.slice(0, cut).trimEnd();
}

// Whether a line joins the next, as Python reads a backslash: the last
// character of the line, with no comment after it, which Python refuses.
const joinsNext = (line) => line.endsWith('\\') && commentAt(line) === -1;

// A name, spelled the way Python spells one. `\w` is ASCII in JavaScript, so
// `[A-Za-z_]\w*` made `année` a name to the script's `=` and not to its `=>` or
// its `<=>`, which refused it with Brython's `invalid syntax`. Marks are in the
// class because a name in Vietnamese or Devanagari carries them.
const ARROW_DERIVED = /^([\p{XID_Start}_]\p{XID_Continue}*)\s*=>\s*(\S[\s\S]*)$/u;

// `=> expr`, the same arrow with nothing to name, which is the effect.
//
// A derived and an effect are the one thing seen twice: both re-run when what
// they read has changed, and they differ only in whether anyone keeps the
// answer. Python already draws that line without a symbol: `x = f()` keeps,
// `f()` alone is done for its effect, so the arrow draws it the same way, and
// the absent name sits at the head of the line where the eye looks for one.
//
// Svelte 4 spelled both `$:` and Svelte 5 split them, because a `$:` statement
// did not show whether it computed or acted. Three of their four reasons were
// about static analysis and do not reach us: dependencies here come from the
// namespace accessors at run time. The fourth is that legibility, and putting
// the difference in the first column is the answer to it.
const ARROW_EFFECT = /^=>\s*(\S[\s\S]*)$/;

// `inspect(count, message)`: a console.log that reruns on its own, and that the
// production build drops entirely.
//
// The values have to be *read again* on every change, so they cannot be handed
// over already read. Svelte solves that for itself, compiling `$inspect(x)`
// into `$.inspect(() => [x], …)`, and the same trick works here one level down:
// the arguments go into a lambda, and calling it re-reads them through the
// namespace accessors, which is what makes Svelte follow them.
//
// Their `$inspect(x).with(fn)` chains, which Python cannot spell: `with` is a
// keyword. `inspect_with(fn, *values)` is that form with the callable in front,
// where Python puts it whenever position stops being enough. The two are read by
// the same rule and told apart by the name alone.
//
// Blank between two of its tokens as Python reads it: a backslash ending a line
// joins it to the next. And a `;` ending the line ends the statement, as
// Python reads `inspect(count);`.
const BLANK = String.raw`(?:\s|\\\n)*`;
const INSPECT = new RegExp(String.raw`^inspect(_with)?${BLANK}\((\s*\S[\s\S]*)\)\s*;?\s*$`);
const INSPECT_OPENED = /^inspect(_with)?\s*(?:\(|\\$)/;
const newlines = (text) => text.split('\n').length - 1;

// The first argument of a call's text and the rest, where Python's parser ends
// the first argument: a comma does not say it, since `lambda kind, *values: …`
// holds one between its parameters and a string or an f-string's field may
// hold one too. A text that does not parse is handed back whole, and the
// module's own parse then says what is wrong with it, at its line.
function firstArgument(text) {
    const call = `f(${text})`;
    let first;

    try {
        first = $B._PyPegen.run_parser(new $B.Parser(call, '<arguments>', 'file')).body[0].value.args[0];
    } catch {
        return [text.trim(), ''];
    }

    // No positional argument to take first, `inspect_with(**options)` or a call
    // with nothing in it, or one that is a whole sequence, `*values`.
    if (first === undefined || first instanceof $B.ast.Starred) return null;

    // Where the first argument ends, by its line and its column, since a call
    // laid out by a formatter puts it on a line of its own; past `f(`. The node
    // ends inside the parentheses that group it, `record` in `(record)`, and
    // the argument ends where they close: cut at the node, `(record` was the
    // callable and `), count` the values.
    const starts = [0];
    for (let i = 0; i < call.length; i++) if (call[i] === '\n') starts.push(i + 1);
    let end = starts[first.end_lineno - 1] + first.end_col_offset - 2;
    while (end < text.length && opened(text.slice(0, end)) > 0) end++;

    return [text.slice(0, end).trim(), text.slice(end).replace(new RegExp(`^${BLANK},`), '').trim()];
}

// `value: str <=>`, a prop that also travels back up, and the fourth of the
// dialect's bindings. They are one system, built around the same sign, and what
// surrounds it says which:
//
//     count = 0                 a name to a value, once
//     doubled => count * 2      a name to an expression, re-run
//     (open := not open)        a name from *inside* an expression
//     value: str <=>            a name that travels both ways
//
// The nameless arrow, `=> expr`, is not one of them: with nothing to bind, it is
// an effect.
//
// The double arrow is the only one of the four that had to be written as a word,
// and the two readings of `<=>` agree for once: two directions, and logic's
// equivalence: the parent and the child hold the same value.
//
// It is sugar over `bindable()`, which stays: a searchable name for the reader
// who arrives from Svelte's `$bindable`, exactly as `derived(lambda: …)` stays
// under `=>`.
//
// The annotation is any expression Python takes, a string or a comparison
// holding `=`, `<` or `>` among them: the line is split at the `<=>` outside
// every string and bracket, as `[name: annotation, default]`. A `;` that ends
// the line ends the statement, as Python reads `b = a * 2;`, and is no part of
// the default, as it is none of an arrow's lambda.
const BINDABLE_HEAD = /^[\p{XID_Start}_]\p{XID_Continue}*\s*:\s*\S/u;

function bindableParts(text) {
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
        else if (depth === 0 && text.startsWith('<=>', i)) {
            const head = text.slice(0, i).trimEnd();
            const rest = text.slice(i + 3).replace(/;\s*$/, '').trim();

            return BINDABLE_HEAD.test(head) ? [text, head, rest === '' ? undefined : rest] : null;
        }
    }

    return null;
}

// Whether a line holds a sign outside its strings.
function signOutside(text, sign) {
    for (let i = 0; i < text.length; i++) {
        const skip = atomic(text, i);

        if (skip > 0) i += skip - 1;
        else if (text.startsWith(sign, i)) return true;
    }

    return false;
}

// Brackets closed on the line, ignoring those inside a string.
const balanced = (expr) => opened(expr) === 0;

// Brackets the line leaves open, ignoring those inside a string: what makes the
// next line a continuation rather than a statement. `lowest` is the depth the
// text went down to: below zero, it closed a bracket it did not open, as the
// arguments of `inspect(count); print(count)` read to the last `)` do.
function opened(expr, lowest = { depth: 0 }) {
    let depth = 0;

    for (let i = 0; i < expr.length; i++) {
        const skip = atomic(expr, i);

        if (skip > 0) {
            i += skip - 1;
            continue;
        }

        const c = expr[i];

        if (c === '(' || c === '[' || c === '{') depth++;
        else if (c === ')' || c === ']' || c === '}') lowest.depth = Math.min(lowest.depth, --depth);
    }

    return depth;
}

// The arguments of one call, and not the tail of one and the head of another.
const enclosed = (expr) => {
    const lowest = { depth: 0 };

    return opened(expr, lowest) === 0 && lowest.depth === 0;
};
// The name the first `:=` of an expression binds in the expression's own scope,
// or null, read off its AST: one in an f-string's field counts, one in the body
// of a lambda of its own binds there and does not, and one in that lambda's
// defaults counts, since a default is evaluated where the lambda is written. A
// text the parser refuses answers null, and the compile that follows reports it.
function walrusIn(expr) {
    let tree;
    try {
        tree = $B._PyPegen.run_parser(new $B.Parser(`(${expr})\n`, '<arrow>', 'file'));
    } catch {
        return null;
    }

    const find = (node) => {
        if (node instanceof $B.ast.NamedExpr) return node.target.id;
        const inside = node instanceof $B.ast.Lambda
            ? [...node.args.defaults, ...node.args.kw_defaults].filter(Boolean)
            : children(node);
        for (const one of inside) {
            const found = find(one);
            if (found !== null) return found;
        }
        return null;
    };

    return find(tree);
}

// How many statements a text is, or 0 for one that does not parse.
function statements(text) {
    try {
        return $B._PyPegen.run_parser(new $B.Parser(`${text}\n`, '<arrow>', 'file')).body.length;
    } catch {
        return 0;
    }
}

const ARROW_INDENTED = /^[ \t]+(?:[\p{XID_Start}_]\p{XID_Continue}*\s*)?=>\s/u;

// Each line's code: the whole line, or, for one beginning inside a string an
// earlier line opened (`continuedLines`), what follows that string on it, and
// nothing where the string runs on past it. Read over the whole source by
// `atomic`, as the lines a string spans are.
function codeOfLines(src) {
    const lines = src.split('\n');
    const code = [...lines];
    let line = 0;
    let start = 0;

    for (let i = 0; i < src.length; i++) {
        const skip = atomic(src, i);

        if (skip === 0) {
            if (src[i] === '\n') [line, start] = [line + 1, i + 1];
            continue;
        }

        const end = i + skip;
        const from = line;

        for (let j = i; j < end; j++) {
            if (src[j] === '\n') {
                [line, start] = [line + 1, j + 1];
                code[line] = '';
            }
        }
        if (line > from) code[line] = lines[line].slice(end - start);
        i = end - 1;
    }

    return code;
}

// The words that open a compound statement, whose body may follow its header
// on the same line.
const COMPOUND = new Set(['def', 'async', 'class', 'if', 'elif', 'else', 'for', 'while', 'with', 'try', 'except', 'finally', 'match', 'case']);

// `count := count + 1` standing alone, where Python asks for parentheses, read
// by the engine's own tokenizer, which knows a string, a comment, a `;`, a
// line a bracket or a backslash carries on, and the `:` that ends the header of
// a compound statement, `if open: shown := {}`: each walrus with its name's
// token, its sign's, and the last token of its statement. None where the
// tokenizer refuses the text, which the compile then reports.
function statementWalruses(src, source) {
    const names = Object.fromEntries(Object.entries($B.py_tokens).map(([name, number]) => [number, name]));
    const kind = (token) => names[token.type];
    const ends = (token) => kind(token) === 'NEWLINE' || kind(token) === 'ENDMARKER' || (kind(token) === 'OP' && token.string === ';');
    const quiet = (token) => ['NL', 'COMMENT', 'INDENT', 'DEDENT', 'ENCODING'].includes(kind(token));
    const opens = (token) => kind(token) === 'OP' && '([{'.includes(token.string);
    const closes = (token) => kind(token) === 'OP' && ')]}'.includes(token.string);
    const found = [];
    let tokens;

    try {
        tokens = $B.tokenizer(src, source, 'file');
    } catch {
        return found;
    }

    let starting = true;
    let head = null;
    let depth = 0;
    let lambdas = 0;

    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];

        if (ends(token) || ['INDENT', 'DEDENT'].includes(kind(token))) {
            [starting, head, depth, lambdas] = [true, null, 0, 0];
            continue;
        }
        if (quiet(token)) continue;

        const next = tokens[i + 1];

        if (starting && kind(token) === 'NAME' && next && kind(next) === 'OP' && next.string === ':=') {
            let inner = 0;
            let last = next;

            for (let j = i + 2; j < tokens.length; j++) {
                const one = tokens[j];

                if (opens(one)) inner++;
                if (closes(one)) inner--;
                if (inner <= 0 && ends(one)) break;
                if (!quiet(one)) last = one;
            }
            found.push({ name: token.string, start: token, sign: next, last });
        }

        if (opens(token)) depth++;
        if (closes(token)) depth--;
        if (starting) head = token.string;
        if (depth === 0 && kind(token) === 'NAME' && token.string === 'lambda') lambdas++;

        // Another starts past the `:` that ends the header of a compound
        // statement, `def add(): count := count + 1`, each `:` of a lambda
        // before it its own, `if f := lambda text: text: caption := f(x)`.
        const colon = kind(token) === 'OP' && token.string === ':' && depth === 0;

        starting = colon && lambdas === 0 && COMPOUND.has(head);
        if (colon && lambdas > 0) lambdas--;
        if (starting) head = null;
    }

    return found;
}

// The lines with each edit made, `{ line, column, length, text }`, a line
// counted from 1: from the last, so that each stands where it was read.
function edited(lines, edits) {
    const out = [...lines];
    const order = (a, b) => b.line - a.line || b.column - a.column;

    for (const { line, column, length, text } of [...edits].sort(order)) {
        out[line - 1] = out[line - 1].slice(0, column) + text + out[line - 1].slice(column + length);
    }

    return out.join('\n');
}

// What a walrus reads its name by in the text Python's scopes are asked of
// (`takeWalruses`), never emitted.
const WALRUS_READ = '__brycomp_walrus';

// A name as Python mangles it in a class, `_Box__count` for `__count` in a
// method of `Box`: one beginning with two underscores and not ending with two,
// in the innermost class around the block, the class's own underscores
// dropped.
function privateName(name, table, block) {
    if (!name.startsWith('__') || name.endsWith('__')) return name;

    for (let at = table.parentOf(block); at !== undefined; at = table.parentOf(at)) {
        if (at.type === $B.SYMBOL_FLAGS.TYPE_CLASS) {
            const owner = at.name.replace(/^_+/, '');

            return owner ? `_${owner}${name}` : name;
        }
    }

    return name;
}

// What may sit between `def …:` and the first statement Python lets a
// declaration stand before on its line: a simple one, not a compound one.
const COMPOUND_NODES = ['If', 'For', 'AsyncFor', 'While', 'With', 'AsyncWith', 'Try', 'TryStar', 'Match', 'FunctionDef', 'AsyncFunctionDef', 'ClassDef'];

// `count := count + 1` on a statement of its own, in a function of a
// component, writes the name a read of it finds there, as Reacthon's writes a
// name of its component: Python refuses a walrus standing alone, so no meaning
// of Python's changes. A name of the component, the one `global` reaches, is
// written through the namespace, as the markup's `:=` writes it
// (`__brycomp_assign`), which no declaration has to come before a read of; one
// of an enclosing function is declared `nonlocal` before the function's first
// read of it. Where the name is resolved is Python's answer, its symbol table,
// asked of the text with each walrus reading its name instead. Between
// parentheses, and in a `.py`, the walrus is Python's. The same lines.
function takeWalruses(src, where, lineOffset, allowed, theirs, starNames) {
    if (!allowed || !src.includes(':=')) return src;

    const found = statementWalruses(src, where);

    if (found.length === 0) return src;

    // A walrus with no value, `count :=` and a comment or a `;` after it,
    // wrote `undefined`; Python refuses it, here at its line.
    for (const { name, sign, last } of found) {
        if (last === sign) {
            const line = sign.lineno + lineOffset;

            throw refuse(`svelthon — \`${name} :=\` writes nothing: the value goes after the sign (${where}:${line})`, where, line);
        }
    }

    const lines = src.split('\n');
    // The value grouped, as the right-hand side of `=` reads it: `count := 1,
    // 2` is the tuple, which handed to the call as two arguments wrote `1`.
    const toComponent = ({ name, start, sign, last }, written) => [
        { line: start.lineno, column: start.col_offset, length: name.length, text: `${CALLS.assign}(${JSON.stringify(written)}` },
        { line: sign.lineno, column: sign.col_offset, length: 2, text: ', (' },
        { line: last.end_lineno, column: last.end_col_offset, length: 0, text: '))' }
    ];
    // Each walrus as the assignment it is, `count = …`, the same columns: a
    // value Python refuses after `=`, a bare generator, is refused as Python
    // refuses it, at its line, and so is anything else the text holds that
    // Python refuses. The value grouped took `x := i for i in xs` for the
    // generator between parentheses.
    const assigned = edited(
        lines,
        found.map(({ sign }) => ({ line: sign.lineno, column: sign.col_offset, length: 2, text: '= ' }))
    );

    try {
        $B._PyPegen.run_parser(new $B.Parser(`${assigned}\n`, where, 'file'));
    } catch {
        return assigned;
    }

    // And grouped as it is written to the component, reading its name: a value
    // that stands only grouped as an argument, `yield "ready"`, made the read
    // a text Python refused, and every walrus of the component was then
    // written to the component, its checks passed by.
    const probe = edited(
        lines,
        found.flatMap(({ start, sign, last }) => [
            { line: start.lineno, column: start.col_offset, length: 0, text: `${WALRUS_READ}(` },
            { line: sign.lineno, column: sign.col_offset, length: 2, text: ', (' },
            { line: last.end_lineno, column: last.end_col_offset, length: 0, text: '))' }
        ])
    );
    let tree;

    // A value that stands only after `=`, `a := b = 1` a second assignment,
    // is refused as Python refuses it grouped, `a = (b = 1)`, at its line.
    try {
        tree = $B._PyPegen.run_parser(new $B.Parser(`${probe}\n`, where, 'file'));
    } catch {
        return edited(
            lines,
            found.flatMap(({ sign, last }) => [
                { line: sign.lineno, column: sign.col_offset, length: 2, text: '= (' },
                { line: last.end_lineno, column: last.end_col_offset, length: 0, text: ')' }
            ])
        );
    }
    let table;

    // What Python's scopes refuse, a `nonlocal` nothing binds, it says, of the
    // text each walrus reading its name: a walrus binds nothing in its
    // function, and handed on as an assignment it bound the name a `nonlocal`
    // below it asked for, every check passed by.
    try {
        table = symbolTable(tree, where);
    } catch {
        return probe;
    }

    const flags = $B.SYMBOL_FLAGS;
    const reads = [];

    walkScoped(table.ast.body, (node, scope) => {
        if (node instanceof $B.ast.Call && node.func instanceof $B.ast.Name && node.func.id === WALRUS_READ) reads.push(scope);
    });

    const bound = moduleBinds(table);
    const imported = new Set([...theirs].map(pythonName));
    const edits = [];
    const declared = new Set();
    // What the star imports bring, read off the modules they import as a
    // route's are (`broughtByStars`); any name, null, when one of them cannot
    // be read, as Python knows it only once the import has run.
    const brought = broughtByStars(table.ast.body, starNames);

    found.forEach((one, index) => {
        const { name, start, sign } = one;
        const scope = reads[index];
        const line = start.lineno + lineOffset;
        const fail = (why) => {
            throw refuse(`svelthon — ${why} (${where}:${line})`, where, line);
        };

        if (scope === null || scope instanceof $B.ast.ClassDef) {
            fail(
                `\`${name} :=\` writes, from a function, the name a read of it finds there; ` +
                    `${scope === null ? 'at the top level of the script' : "in a class's body"}, \`${name} = …\` binds it`
            );
        }

        const block = table.blockOf(scope);
        // As Python reads the name: NFKC-normalised, `K` the `K` the table
        // holds, and in a class a private one mangled, `__count` in a method
        // of `Box` the `_Box__count` it binds. Looked up and written by the
        // text, the walrus missed the one and wrote the component's `__count`
        // past a parameter `_Box__count`.
        const python = privateName(pythonName(name), table, block);
        const resolved = scopeIn(block, python);

        if (resolved === flags.LOCAL || resolved === flags.CELL) {
            fail(
                `\`${name}\` is \`${scope.name}\`'s own, a parameter or a name it binds, so \`${name} :=\` ` +
                    `would write another \`${name}\` than the one it reads; write \`${name} = …\`, or declare it \`global\``
            );
        }

        if (resolved === flags.FREE) {
            edits.push({ line: sign.lineno, column: sign.col_offset, length: 2, text: '=' });

            const key = `${scope.lineno}:${scope.col_offset}:${python}`;

            if (declared.has(key) || $B.str_dict_get(block.symbols, python, 0) & flags.DEF_NONLOCAL) return;
            declared.add(key);

            // Before the function's first statement, where Python takes a
            // declaration on the same line; or before the walrus itself, when
            // nothing in the function reads the name earlier.
            const [first, second] = scope.body;
            const opening = first instanceof $B.ast.Expr && first.value instanceof $B.ast.Constant && typeof first.value.value === 'string' && second ? second : first;
            const simple = !COMPOUND_NODES.some((kind) => opening instanceof $B.ast[kind]);
            let earlier = false;

            walkScoped([scope], (node, inner) => {
                const before = node.lineno < start.lineno || (node.lineno === start.lineno && node.col_offset < start.col_offset);

                if (inner === scope && node instanceof $B.ast.Name && node.id === python && before) earlier = true;
            });

            if (!simple && earlier) {
                fail(
                    `\`${name} :=\` writes the \`${name}\` of the function around \`${scope.name}\`, which reads it ` +
                        `earlier, in a statement Python takes no declaration before; write \`nonlocal ${name}\` at the top of \`${scope.name}\``
                );
            }

            const slot = simple ? { line: opening.lineno, column: opening.col_offset } : { line: start.lineno, column: start.col_offset };

            edits.push({ ...slot, length: 0, text: `nonlocal ${name}; ` });
            return;
        }

        // A JavaScript import is refused as the markup's write of one is
        // (`refuseImportWrites`).
        if (brought !== null && !brought.has(python) && !bound.has(python) && !imported.has(python)) {
            fail(`nothing in the script binds \`${name}\`, which \`${name} :=\` would write; bind it at the top level of the script, \`${name} = …\``);
        }

        edits.push(...toComponent(one, python));
    });

    return edited(lines, edits);
}

// `theirs` names what the author imported with `importjs`, `moduleNames` what
// the `<script module>` binds.
function takeArrows(src, where, lineOffset, allowed, theirs = new Set(), moduleNames = []) {
    const lines = src.split('\n');
    const continued = continuedLines(src);
    const codeLines = codeOfLines(src);
    const out = [];
    let anonymous = 0;
    // Brackets left open, and a backslash at the end of the line before: the
    // line is then the continuation of a statement, whatever its column, and no
    // sign is read on it.
    let depth = 0;
    let joined = false;

    for (let n = 0; n < lines.length; n++) {
        const line = lines[n];
        const lineno = n + 1 + lineOffset;
        const at = `${where}:${lineno}`;
        const kind = (named) => (named ? 'derived' : 'effect');
        const aKind = (named) => (named ? 'a derived' : 'an effect');
        const code = !continued[n];

        if (code && ARROW_INDENTED.test(line)) {
            throw refuse(
                `svelthon — a derived and an effect both belong at the top level of ` +
                    `the module, and \`=>\` is only read there (${at})`,
                where,
                lineno
            );
        }

        // Read without its trailing comment, so a sign may carry one the way
        // every other line of Python does. See `commentAt`.
        const cut = code ? commentAt(line) : -1;
        const text = cut === -1 ? line : line.slice(0, cut).trimEnd();
        const statement = code && depth === 0 && !joined;
        // A line beginning inside a string an earlier line opened counts from
        // where the string ends (`codeOfLines`): its brackets closed the
        // statement's, and the line after it was read as more of it.
        const tail = code ? text : uncommented(codeLines[n]);

        depth = Math.max(0, depth + opened(tail));
        joined = joinsNext(code ? line : codeLines[n]);

        const found = statement ? text.match(ARROW_DERIVED) || text.match(ARROW_EFFECT) : null;

        // A named match carries the name in group 1 and the expression in 2; an
        // anonymous one has the expression in 1, and its name is generated.
        const named = found && found.length > 2;
        // A `;` that ends the line ends the statement, as Python reads `b = a
        // * 2;`, and is no part of the lambda the arrow becomes.
        const expression = found && (named ? found[2] : found[1]).replace(/;\s*$/, '');

        // The expression has to finish on its line. A `{` or a `(` left open
        // would swallow the lines under it into a lambda, and Brython would
        // report a mismatched bracket several lines further down, which says
        // nothing about what to do. This says it, for a backslash at the end of
        // the line as well, and for a string between triple quotes that runs
        // over it, inside which the rewrite closed the lambda.
        if (found && (!balanced(expression) || joined || continued[n + 1] === true)) {
            throw refuse(
                `svelthon — ${aKind(named)} written with \`=>\` must fit on one line; ` +
                    `use @${kind(named)} on a def for anything longer (${at})`,
                where,
                lineno
            );
        }

        // The right-hand side becomes the body of a lambda, and a name `:=`
        // binds there is the lambda's: in `doubled => (half := count) * 2`,
        // `half` would stay unbound in the module, where `=` binds it.
        const walrus = found ? walrusIn(expression) : null;

        if (walrus !== null) {
            throw refuse(
                `svelthon — \`${walrus} :=\` inside \`=>\` would bind \`${walrus}\` in the ` +
                    `lambda the ${kind(named)} becomes, not in the module; assign it on a ` +
                    `line of its own (${at})`,
                where,
                lineno
            );
        }

        // `b => a * 2; c = 3`: past the `;` is another statement, which the
        // lambda the arrow becomes cannot hold, and Brython said `invalid
        // syntax` and no more, as `inspect(n); z = 3` is told why.
        if (found && statements(expression) > 1) {
            throw refuse(
                `svelthon — ${aKind(named)} written with \`=>\` is a statement on a line of its own; ` +
                    `sharing one, the \`;\` starts another, which goes on a line of its own (${at})`,
                where,
                lineno
            );
        }

        if (found && !allowed) {
            throw refuse(
                `svelthon — \`=>\` belongs to a component; a .py module writes ` +
                    `${aKind(named)} with the @${kind(named)} decorator (${at})`,
                where,
                lineno
            );
        }

        // `inspect(…)` at the top level of a component, whose arguments become a
        // lambda so that they are read again on every change. A call to an
        // `inspect` the author imported from JavaScript, or bound in the
        // `<script module>`, is theirs, as written: the module's was handed a
        // callback, and `inspect_with(*values)` refused.
        //
        // One left open on its line, as a formatter lays out a long call, is
        // the lines up to the one that closes it, read as one statement and
        // written back over as many lines, so every line keeps its number; so
        // is one a backslash joins to the line after it.
        let call = text;
        let last = n;
        // A backslash a comment follows, which Python refuses and the comment
        // cut would have hidden: the call is left as written, for Python to say.
        let refused = text.endsWith('\\') && !joined;

        if (statement && !found && allowed && INSPECT_OPENED.test(text) && (depth > 0 || joined)) {
            const gathered = [text];

            while ((depth > 0 || joined) && last + 1 < lines.length) {
                last += 1;
                // A line beginning inside a string keeps the string, and loses
                // the comment after it, as every other line does.
                const counted = uncommented(codeLines[last]);
                const kept = lines[last].slice(0, lines[last].length - codeLines[last].length) + counted;

                depth = Math.max(0, depth + opened(counted));
                joined = joinsNext(codeLines[last]);
                refused ||= counted.endsWith('\\') && !joined;
                gathered.push(kept);
            }

            call = gathered.join('\n');
        }

        const matched = statement && !found && allowed && !refused ? call.match(INSPECT) : null;
        const inspected = matched && enclosed(matched[2]) ? matched : null;
        const rune = inspected && (inspected[1] ? 'inspect_with' : 'inspect');
        const watched = inspected && !theirs.has(rune) && !moduleNames.includes(rune) ? inspected : null;

        if (last > n && !watched) {
            out.push(...lines.slice(n, last + 1));
            n = last;
            continue;
        }

        n = last;

        // `value: str <=>`, with an optional fallback after the arrow.
        const both = statement && !found && !watched ? bindableParts(text) : null;

        // A prop written with `<=>` fits on its line, as a derived written with
        // `=>` does: one whose annotation or default ran over lines reached
        // Brython as no Python at all, and its `SyntaxError` said nothing of it.
        // A string between triple quotes runs over them too, and the sign after
        // one an earlier line opened is on what follows it (`codeOfLines`).
        const over = depth > 0 || joined || continued[n + 1] === true;

        if (statement ? both !== null && over : signOutside(tail, '<=>')) {
            throw refuse(
                `svelthon — a prop written with \`<=>\` must fit on one line; ` +
                    `use bindable() on an annotated assignment for anything longer (${at})`,
                where,
                lineno
            );
        }

        if (both && !allowed) {
            throw refuse(
                `svelthon — \`<=>\` marks a prop, and a prop belongs to a component; ` +
                    `a module has no parent to bind with (${at})`,
                where,
                lineno
            );
        }

        // Each sign is written with a marker, and one the author imported from
        // JavaScript under that name, or bound in the `<script module>`, would
        // be called in its place, as Svelte reads the rune as a store of it.
        const marker = found ? kind(named) : both ? 'bindable' : null;
        const sign = both ? '<=>' : named ? 'name =>' : '=>';

        if (theirs.has(marker)) {
            throw refuse(
                `svelthon — \`${sign}\` is written with ` +
                    `\`${marker}\`, and \`${marker}\` here is the one imported from JavaScript; ` +
                    `import it under another name, \`importjs {${marker} as …}\` (${at})`,
                where,
                lineno
            );
        }

        if (marker !== null && moduleNames.includes(marker)) {
            throw refuse(
                `svelthon — \`${sign}\` is written with \`${marker}\`, and \`${marker}\` here is the ` +
                    `one the \`<script module>\` binds; bind it there under another name (${at})`,
                where,
                lineno
            );
        }

        // A call over several lines is written back over as many: what the
        // rewrite trims off its arguments is given back as blank lines below.
        const lined = (rewritten) => rewritten + '\n'.repeat(Math.max(0, newlines(call) - newlines(rewritten)));

        if (!found && !watched && !both) out.push(line);
        else if (watched && watched[1]) {
            // `inspect_with(logger, *values)`: two roles Svelte evaluates apart,
            // the values when it inspects and the logger when it logs. So two
            // lambdas, handed over as a pair that costs nothing to build.
            const parts = firstArgument(watched[2]);

            if (parts === null) {
                throw refuse(
                    `svelthon — \`inspect_with\` takes the function that logs first, then the values it ` +
                        `watches: \`inspect_with(print, count)\` (${at})`,
                    where,
                    lineno
                );
            }

            const [logger, values] = parts;
            out.push(
                lined(`__brycomp_inspect_${anonymous++} = inspect_with(lambda: (lambda: [${values}], lambda: ${logger}))`)
            );
        } else if (watched)
            out.push(lined(`__brycomp_inspect_${anonymous++} = inspect(lambda: [${watched[2]}])`));
        // The right-hand side in parentheses, as the `=` it stands for reads it:
        // `pair => a, b` is the tuple `(a, b)`, and `=> f(a), g(a)` makes both
        // calls in the effect, rather than a second argument of the marker.
        else if (both) out.push(`${both[1]} = bindable(${both[2] ? `(${both[2]})` : ''})`);
        else if (named) out.push(`${found[1]} = derived(lambda: (${expression}))`);
        // The generated name is bound like any other effect's, so it stays out
        // of the way with the dunder prefix Python already reads as private.
        else out.push(`__brycomp_effect_${anonymous++} = effect(lambda: (${expression}))`);
    }

    return out.join('\n');
}

// The file an import names, without the query or the hash a bundler reads, as
// Vite reads it: `./Child.svelte?variant=one` is `./Child.svelte`.
const importedFile = (from) => from.replace(/[?#].*$/s, '');

// The components a component's Python imports by default from a `.svelte`
// file, `importjs Child from "./Child.svelte"`, read by the same rule as the
// compiler reads the line: what each local name is, and where it comes from.
// Nothing for a script the compiler would refuse, which it then does itself.
function componentImports(src, where) {
    try {
        return takeImportJs(HOST, src, where, 0, true)
            .imports.filter((one) => importedFile(one.from).endsWith('.svelte'))
            .flatMap((one) =>
                one.entries
                    .filter((entry) => entry.name === null || entry.name === 'default')
                    .map((entry) => ({ local: entry.local, from: one.from }))
            );
    } catch {
        return [];
    }
}

// What Vite's dependency scanner is handed for a component's Python, or a
// `.py`'s (`component`), which it would read as JavaScript: the modules it
// imports from JavaScript, the packages among them being what it pre-bundles,
// the files of the modules it imports of Python (`found`), which the scan reads
// in turn, and the bridge the compiled code imports, whose own packages the
// scanner then finds: told nothing of it, Vite found the engine and `esm-env`
// at the first visit, optimized them then and reloaded the page. A package only
// a `.py` brought was found so too.
//
// Read as the compile reads it, with the names its `<script module>` binds
// (`jsNames`): told none, a call of the module's own `inspect_with(*values)`
// read as Svelthon's, refused, and the scan was handed nothing of the
// author's. And the `importjs` lines of a script whose Python does not read,
// which they are lines of their own in: nothing of the author's only for one
// the compiler would refuse there, which it then does itself.
export function scannedScript(src, found = () => [], component = true, jsNames = []) {
    const read = readScript(src, 'scan', jsNames, component);
    const python = read === null ? [] : [...moduleImports(read.tree).found.keys()].flatMap(found);

    return [HOST.bridge, ...(read?.from ?? importJsOf(src, component)), ...python].map((one) => `import ${JSON.stringify(one)};`).join('\n');
}

const importJsOf = (src, component) => {
    try {
        return takeImportJs(HOST, $B.unindent(src), 'scan', 0, component).imports.map((one) => one.from);
    } catch {
        return [];
    }
};

// `src/counter_store.svelte.py` → `counter_store`, the name Python imports it by.
// The `.svelte` marker says the module is reactive; it is not part of its name,
// any more than it is for a `.svelte.ts`. The path is the project's, written
// with Windows' separators there.
const pythonModuleName = (source) => source.split(/[/\\]/).pop().replace(/(\.svelte)?\.py$/, '');

// Every name the runtime lends the generated code arrives under a `__` spelling.
//
// A component's own declarations sit in the same scope, and `group`, `init`,
// `track`, `follow` or `schedule` are words a Python author writes. Neither
// guard covers them: `JS_RESERVED` refuses what JavaScript will not take, and
// the locked list Svelthon's own vocabulary. The runtime's names are a third
// category, and the answer is a prefix, as `helpers as __brycomp_helpers` has.
//
// The list is written out rather than derived, so the spelling exists as text in
// this file: `tests/generated-names.test.js` checks that the markup pass and the
// compiler agree on every `__brycomp_name`, by reading both files, and a name computed
// at run time is invisible to it. Three of them carry the spelling the markup
// pass emits, which is why this is a map and not a prefix.
const RUNTIME = {
    bind: '__brycomp_bind',
    track: '__brycomp_track',
    changesNothing: '__brycomp_changesNothing',
    follow: '__brycomp_follow',
    followOwn: '__brycomp_followOwn',
    SHAPING: '__brycomp_SHAPING',
    pyError: '__brycomp_pyError',
    pyDerive: '__brycomp_pyDerive',
    pyRead: '__brycomp_pyRead',
    pyEvent: '__brycomp_pyEvent',
    pyAttach: '__brycomp_pyAttach',
    plainData: '__brycomp_plainData',
    pyArg: '__brycomp_pyArg',
    pyData: '__brycomp_pyData',
    pyCall: '__brycomp_pyCall',
    pyTeardown: '__brycomp_pyTeardown',
    laterRoot: '__brycomp_laterRoot',
    pyComponent: '__brycomp_pyComponent',
    pyHook: '__brycomp_pyHook',
    pyExpression: '__brycomp_pyExpression',
    invoke: '__brycomp_invoke',
    pyExport: '__brycomp_pyExport',
    routeLoad: '__brycomp_routeLoad',
    routeServerLoad: '__brycomp_routeServerLoad',
    jsServerLoad: '__brycomp_jsServerLoad',
    routeActions: '__brycomp_routeActions',
    routeData: '__brycomp_routeData',
    liveExport: '__brycomp_liveExport',
    readOnlyImport: '__brycomp_readOnlyImport',
    readOnlyProp: '__brycomp_readOnlyProp',
    templateFrom: '__brycomp_templateFrom',
    placeLines: '__brycomp_placeLines',
    assignName: '__brycomp_assignName',
    jsCall: '__brycomp_jsCall',
    pyBind: '__brycomp_pyBind',
    plainScalar: '__brycomp_plainScalar',
    storeMember: '__brycomp_storeMember',
    storeValue: '__brycomp_storeValue',
    storeTrack: '__brycomp_storeTrack',
    storeHeld: '__brycomp_storeHeld',
    storeShown: '__brycomp_storeShown',
    storeFacade: '__brycomp_storeFacade',
    exportedMember: '__brycomp_exportedMember',
    directiveAction: '__brycomp_directiveAction',
    directiveTransition: '__brycomp_directiveTransition',
    directiveAnimate: '__brycomp_directiveAnimate',
    NONE: '__brycomp_NONE',
    helpers: '__brycomp_helpers',
    unsubscribe: '__brycomp_unsubscribe',
    unproxied: '__brycomp_unproxied',
    handOver: '__brycomp_handOver',
    pythonModule: '__brycomp_pythonModule',
    withNamespace: '__brycomp_withNamespace',
    __brycomp_pybridge: '__brycomp_pybridge',
    jsGlobal: '__brycomp_global',
    group: CALLS.group,
    readAttr: CALLS.getattr,
    restOf: CALLS.rest,
    unpackStarred: CALLS.unpack,
    writeAttr: CALLS.setattr,
    writeItem: CALLS.setitem,
    pySlice: CALLS.slice,
    templateText: CALLS.tstring
};

// What stands in for the standard modules an author reaches for first: a
// builtin, the helpers the runtime injects, and `js`.
const MODULE_INSTEAD = {
    json: '`from_json(text)` reads JSON and `to_json(value)` writes it',
    math: '`abs`, `round`, `min`, `max` and `pow` are builtins, and `js.Math` holds the rest',
    random: '`js.Math.random()` draws a number',
    datetime: '`date` and `from_now` show a date, and `js.Date` reads the clock',
    time: '`js.Date.now()` reads the clock'
};

// What a component's namespace holds for the functions of its template to
// call, each with the JavaScript that answers it. Not Python's own bool() and
// str(): a template may hold a foreign JavaScript value, a DOM node from
// bind:this, on which Brython's classifier trips. These fall back.
const ADAPTERS = {
    [CALLS.truthy]: '__brycomp_pybridge.truthy',
    [CALLS.hidden]: '__brycomp_pybridge.hidden',
    [CALLS.text]: '__brycomp_pybridge.str',
    // A value alone in an attribute of text, written as `CALLS.text` writes it,
    // and one a spread written after it may override.
    [CALLS.attr]: '__brycomp_pybridge.attr',
    [CALLS.heldAttr]: '__brycomp_pybridge.heldAttr',
    [CALLS.html]: '__brycomp_pybridge.html',
    [CALLS.seq]: '__brycomp_pybridge.seq',
    [CALLS.key]: '__brycomp_pybridge.key',
    [CALLS.class]: '__brycomp_pybridge.klass',
    // A handler in a spread is adapted as one written by name.
    [CALLS.spreadElement]: `(value) => __brycomp_pybridge.spreadElement(value, ${CALLS.event})`,
    // And on a control a `bind:group` binds, its `value` as the group reads it.
    [CALLS.spreadChoice]: `(value) => __brycomp_pybridge.spreadElement(value, ${CALLS.event}, true)`,
    // And on a custom element, whose properties take the values as they are.
    [CALLS.spreadCustom]: `(value) => __brycomp_pybridge.spreadElement(value, ${CALLS.event}, false, true)`,
    // And one no spread follows, the names written after it (`later`).
    [CALLS.spreadBefore]: `(later, grouped) => (value) => __brycomp_pybridge.spreadElement(value, ${CALLS.event}, grouped, false, later)`,
    // And in MathML, whose attributes are text.
    [CALLS.spreadMath]: `(later) => (value) => __brycomp_pybridge.spreadElement(value, ${CALLS.event}, false, false, later, true)`,
    [CALLS.spread]: '__brycomp_pybridge.spread',
    [CALLS.spreadPython]: '__brycomp_pybridge.spreadPython',
    // And on a `<svelte:element>`, the entries, which its name then reads.
    [CALLS.spreadEntries]: '__brycomp_pybridge.spreadEntries',
    // A value boxed anew at each read, which its `<svelte:element>` then reads.
    [CALLS.boxed]: '(value) => [value]',
    [CALLS.bound]: '__brycomp_pybridge.bound',
    // Bound under their own names: the template bridge's, and the runtime's
    // imported under them (`RUNTIME`).
    ...Object.fromEntries([CALLS.assign, CALLS.getattr, CALLS.rest, CALLS.unpack, CALLS.setattr, CALLS.setitem, CALLS.slice, CALLS.tstring].map((one) => [one, one]))
};

// What Brycomp is told of the framework it compiles for, by the interface its
// door writes out: the name its refusals are said under, the tool the author
// ran; the module the generated code imports its runtime from; the names it
// reaches that runtime by; the words it reserves, the locked ones of its
// injection, a component's alone free in a plain `.py`, and what of its
// injection may still be shadowed; what stands in for a standard module; the
// name of the plugin's option a module is also found on, `path`; how a name
// becomes a state, Svelte's state with a revision beside it, which a change in
// place moves while the value keeps its identity, and which a read reads with
// the value, or with what it holds as itself (`stateRead`); Svelthon's own signs
// made Python (`takeArrows`); and Svelte's
// runes, whose names no binding of the component may take: Svelte reads
// `$state` as a store once `state` is bound, so a JavaScript import of one is
// held under another variable (Brycomp's), and a `def`'s wrapper too
// (`wrapperName`); the adapters of the template, which its functions then
// read off the namespace, where a search at each call found them; and where
// Bryntime does `d[k]`, `d.get(k)`, `x in c`, `==` and `!=` inline, which the
// generated code calls (`fast`): a keystroke of a page that rebuilds a draft
// from every row was a fifth slower through the engine's general path.
const HOST = {
    name: 'svelthon',
    bridge: 'svelthon/bridge',
    runtime: RUNTIME,
    reserved: {
        words: INJECTED.filter((one) => one.locked).map((one) => ({ name: one.name, component: one.component === true })),
        said: 'The helpers, `date`, `slugify`, `to_json` and the rest, may still be shadowed; the decorators may not.'
    },
    instead: MODULE_INSTEAD,
    pathOption: 'path',
    state: {
        cell: (name, cell, bumped) => [
            `let ${cell} = $state.raw(undefined);`,
            `let ${rev(name)} = $state.raw(0);`,
            `const ${bumped} = () => { ${rev(name)} += 1; };`
        ],
        value: (cell, name) => stateRead(name, cell),
        read: (name, cell) => `(${rev(name)}, ${stateRead(name, cell)})`,
        write: (cell, value) => `${cell} = ${value}`
    },
    rewrite: (text, { source, lineOffset, component, bound, jsNames = [], starNames = null }) =>
        takeWalruses(takeArrows(text, source, lineOffset, component, bound, jsNames), source, lineOffset, component, bound, starNames),
    // Each declaration's marker read as its own statement's (`runeMarkerWords`).
    translate: (text, tree, names) => translateMarkers(text, tree, names),
    // A name of the `<script module>`, read off the getters the markup pass
    // lays down in that script's own scope (`MODULE_READERS`).
    moduleName: (name) => `${MODULE_READERS}[${JSON.stringify(name)}]`,
    runes: ['state', 'derived', 'effect', 'props', 'bindable', 'inspect', 'host'],
    adapters: Object.keys(ADAPTERS),
    fast: '$bryntimeFast'
};

// The getters of the names the `<script module>` binds, which the markup pass
// lays down in that script (`moduleReaders` in svelthon.js): the instance
// script is a scope inside it, where the compiler declares names of its own,
// `__rev_value__` beside the author's `value__`, and a bare read of the
// module's `__rev_value__` found the instance's. Getters, so a name is read as
// it holds now.
const MODULE_READERS = '__brycomp_svelthon_module';

// The questions the runtime asks of Svelte, answered by runes, handed to the
// bridge the module imports as `bridge`: a store's, in its own module, and a
// component's, in its `<script module>` (`hooksInstalled` in svelthon.js).
//
// Whether a reaction is reading (`host.reacting` in Bryntime), whether a write
// would be refused here, asked by a write of the value a state already holds,
// which Svelte checks and which changes nothing (`host.refuses`), and Svelte's
// own state of an object, which an object whose properties are a getter or a
// setter is made into as it enters a container (`proxying`): a box of its own
// at each call, so a write to it is allowed wherever the call is made. And a
// derived of Svelte's, which a binding's read crosses through (`boundRead`).
const bridgeHooks = (bridge) => [
    `${bridge}.tracking(() => $effect.tracking());`,
    `let __brycomp_svelthon_unchanged = $state.raw(0);`,
    `${bridge}.refusing(() => { __brycomp_svelthon_unchanged = 0; });`,
    `class __brycomp_SvelthonStateBox { value = $state(); }`,
    `${bridge}.proxying((value) => { const box = new __brycomp_SvelthonStateBox(); box.value = value; return box.value; });`,
    `${bridge}.deriving((read) => { const value = $derived.by(read); return () => value; });`
];

// How many positional arguments a caller may hand a Python function, read off
// its signature so the wrapper can drop the rest.
//
// Not `args.args.length` alone, which is only the middle third of a positional
// signature: `def positional(x, /, y)` puts `x` in `posonlyargs`, and
// `def variadic(*values)` has no `args` at all.
//
// `Infinity` for a `*args`, because there is no number to truncate to: it is a
// JavaScript literal and `slice(0, Infinity)` is the whole list. Truncation
// exists to keep a DOM event object out of a handler that never asked for one,
// and a function that asks for everything has asked for that too.
const arityOf = (args) =>
    args && args.vararg
        ? Infinity
        : ((args && args.posonlyargs) || []).length + ((args && args.args) || []).length;

// Which wrapper a component's function gets: the runtime holds both, and this
// says which one. An expression function the markup compiled takes its arguments
// already Python; everything else here is called by Svelte, with Svelte's values.
const componentWrapper = (f) => (f.name.startsWith(EXPR_PREFIX) ? '__brycomp_pyExpression' : '__brycomp_pyComponent');

// The template functions whose value Python reads again, named so by the markup
// pass: a declaration of the markup and a `{@render}` argument (`py_`), and a
// default inside a pattern (`lazy_`). Their value is handed back as it is.
const KEPT_PYTHON = /^__brycomp_expr_(?:py|lazy)_/;
// An expression whose value a binding compares, named by how: `scalar_`, a
// container keeping its identity and a scalar made JavaScript's,
// `selection_`, the list of a `<select multiple>`, item by item, and
// `choice_`, the value of a control a `bind:group` binds.
const COMPARED = /^__brycomp_expr_(scalar|selection|choice)_/;
// A prop handed to a child written in Python (`child_`): the Python value
// itself, None the `undefined` it is at every door.
const HANDED = /^__brycomp_expr_child_/;
// The write half of a binding, `set_`, which an input event calls and not the
// render.
const WRITES = /^__brycomp_expr_set_/;

// A helper takes no name the author's script or JavaScript already gives the
// module (`foreign`): `importjs {host}` is the author's `host`, which the helper
// would replace, and would write a `$host()` a component may not hold.
const injectable = (one, { declared, foreign = [], names, starred, element }, component) =>
    (component || !one.component) &&
    !declared.includes(one.name) &&
    !foreign.includes(one.name) &&
    (!one.whenRead || names.has(one.name)) &&
    (!one.element || element || !starred);

// A locked name is Svelthon's own word (`HOST.reserved`), refused by Brycomp.
// The compiler's own prefix (Brycomp's `COMPILER_PREFIX`, `__brycomp_`) starts
// every name this file builds, out of the author's (`__brycomp_fn_go`,
// `__brycomp_rev_c`) or not (`__brycomp_proto`), declared in the same scope as
// the author's names.
const GENERATED = new RegExp(`^(?:${EXPR_PREFIX}|__brycomp_inspect_|__brycomp_effect_)`);

// `refuseLocked` lets those shapes through because the compiler writes them;
// the author's own text must not hold one, or a function the compiler writes
// under that name replaces theirs without a word. Asked of the source as
// written, before anything is added to it, by Python's own tokenizer, so a
// name in a string or a comment is not one.
const NAME_TOKEN = 1;

function refuseGeneratedSpelling(src, source, lineOffset) {
    let tokens;
    try {
        tokens = [...$B.tokenizer(`${$B.unindent(src)}\n`, source, 'file')];
    } catch {
        return; // the compile that follows reports what the tokenizer could not read
    }

    const token = tokens.find((one) => one.type === NAME_TOKEN && GENERATED.test(one.string));
    if (token === undefined) return;

    const line = token.lineno + lineOffset;
    throw refuse(
        `svelthon — \`${token.string}\` is a name the compiler writes itself, for a ` +
            `template expression or an arrow, and one it writes would replace yours; ` +
            `choose another (${source}:${line})`,
        source,
        line
    );
}

function refuseLocked(declared, component, source, lines, lineOffset = 0) {
    // Three shapes the compiler writes into the author's source before it is
    // parsed, the markup pass's expressions and the two the arrow rewrites give
    // a name to, so they arrive here among the declared names. They are
    // the only ones this rule lets through, and they are ours.
    const reserved = declared.find(
        (name) => COMPILER_PREFIX.test(name) && !GENERATED.test(name)
    );

    if (reserved !== undefined) {
        const at = lines?.get(reserved);

        throw refuse(
            `svelthon — \`${reserved}\` starts with \`__brycomp_\`, which is the compiler's own ` +
                `prefix (${at === undefined ? source : `${source}:${at + lineOffset}`}). Every ` +
                `name it writes beside yours starts with it, in the same scope, so a name of ` +
                `that shape collides with one of them. Any other name is yours.`,
            source,
            at === undefined ? undefined : at + lineOffset
        );
    }

    // `surface()` records where each name was bound, so the refusal names the
    // line the word was taken on (Brycomp's `refuseHostWords`). A name that came
    // from `reserved` rather than from a binding has none.
    refuseHostWords(HOST, declared, component, source, lines, lineOffset);
}


// A rune or `@export` on a name already declared: the first declaration decides
// what the name is, so the marker would be dropped. Said at its line, with the
// line that took the name.
function refuseRemarked(remarked, source, lines, lineOffset = 0) {
    const [found] = remarked;

    if (found === undefined) return;

    const first = lines?.get(found.name);
    const line = found.line + lineOffset;

    throw refuse(
        `svelthon — \`${found.name}\` is already declared` +
            (first === undefined ? '' : ` at line ${first + lineOffset}`) +
            `, and \`${found.spelling}\` would be read on a name the first declaration ` +
            `has decided (${source}:${line}). A name carrying a rune or \`@export\` is ` +
            `declared once: drop the earlier one, or rename one of the two.`,
        source,
        line
    );
}

const injections = (c, component) =>
    INJECTED.filter((one) => injectable(one, c, component)).map(
        (one) => `__brycomp_bind(__brycomp_proto, '${one.name}', ${one.value}, undefined, undefined, false);`
    );

// The lines those injections need in the component's preamble, before any of
// them is bound.
const injectedPreamble = (c, component) =>
    INJECTED.filter((one) => one.emitted && injectable(one, c, component)).map((one) => one.emitted);

// Module-level names, read off the AST rather than the generated JS, since the
// codegen mangles function names (`increment941818`) but the AST has the truth.
// `bindable()` and `derived()` are markers: the compiler reads them off the AST
// and the injected value is the identity, so nothing of them survives to run.
const isCallTo = (node, name) =>
    node.value instanceof $B.ast.Call &&
    node.value.func instanceof $B.ast.Name &&
    node.value.func.id === name;

// `theirs` says a name is the author's where it is read, an `importjs
// {derived}` among them: a decorator of theirs is no marker of ours.
const hasDecorator = (node, name, theirs = () => false) =>
    !theirs(name) && (node.decorator_list || []).some((d) => d instanceof $B.ast.Name && d.id === name);

// `@effect.pre`, a dotted decorator, which is a different AST node: an
// `Attribute` over a `Name`, not a `Name`. The dotted form is PEP 318's original
// grammar, and the one Python uses to name a variant of something: `@property`
// and `@x.setter`. A standalone `@pre` would promise a composability that does
// not exist.
const hasDottedDecorator = (node, name, attribute, theirs = () => false) =>
    !theirs(name) &&
    (node.decorator_list || []).some(
        (d) =>
            d instanceof $B.ast.Attribute &&
            d.attr === attribute &&
            d.value instanceof $B.ast.Name &&
            d.value.id === name
    );

// A rune lives at the top level of a component's module, and nowhere else.
// `surface()` reads the AST and never descends into a `def` or a `class`, so a
// rune written deeper is built and wired to nothing.
//
// The arrow already refused this, by indentation, before parsing. The decorator
// said nothing at all, so the same construct spoke under one spelling and
// vanished under the other, which is worse than either rule on its own.
const RUNE_NAMES = new Set(['effect', 'derived', 'inspect', 'inspect_with']);

const decoratorSpelling = (node, theirs = () => false) => {
    for (const one of node.decorator_list || []) {
        if (one instanceof $B.ast.Name && RUNE_NAMES.has(one.id) && !theirs(one.id)) return `@${one.id}`;
        if (
            one instanceof $B.ast.Attribute &&
            one.value instanceof $B.ast.Name &&
            RUNE_NAMES.has(one.value.id) &&
            !theirs(one.value.id)
        ) {
            return `@${one.value.id}.${one.attr}`;
        }
    }

    return null;
};

// The runes whose spelling is a call standing alone, `inspect(count)`: the
// top level reads them as a statement, so a deeper one is the same construct.
const STATEMENT_RUNES = new Set(['inspect', 'inspect_with']);

// `effect(f)` and `derived(f)` are the call spelling of a decorator, and at run
// time a decorator is the identity: what the compiler wires is read off a
// declaration. Written as a statement, at any level, the call is a declaration
// of nothing, and the effect would never run.
const BARE_MARKERS = new Set(['effect', 'derived']);

const bareMarker = (node, theirs) => {
    if (!(node instanceof $B.ast.Expr) || !(node.value instanceof $B.ast.Call)) return null;

    const callee = node.value.func;
    const name =
        callee instanceof $B.ast.Name
            ? callee.id
            : callee instanceof $B.ast.Attribute && callee.value instanceof $B.ast.Name
              ? callee.value.id
              : null;

    if (!BARE_MARKERS.has(name) || theirs(name)) return null;

    return callee instanceof $B.ast.Name ? `${name}(…)` : `${name}.${callee.attr}(…)`;
};

// A call to either name is ours unless the name is the author's where it is
// read (`theirs`, see `refuseNestedRunes`), which is theirs to call alone.
function refuseBareMarker(node, source, lineOffset, theirs) {
    const spelling = bareMarker(node, theirs);
    if (spelling === null) return;

    const line = node.lineno + lineOffset;
    const instead = spelling.startsWith('effect')
        ? 'an effect is `=> expression`, or a `def` decorated with `@effect`'
        : 'a derived value is `name => expression`, or a `def` decorated with `@derived`';

    throw refuse(
        `svelthon — \`${spelling}\` written alone declares nothing, so it would never run: ` +
            `${instead} (${source}:${line})`,
        source,
        line
    );
}

// Whether a name is the author's where it is read: one the module imported or
// declared (`theirs`), or one the function or the class `block` binds itself, a
// parameter or a local, which Python reads there whatever it is spelled. `def
// play(sound, effect): effect(sound)` calls the parameter.
const authorsName = (theirs, block) => (name) =>
    theirs.has(name) || (block !== null && block !== undefined && !isGlobalScope(scopeIn(block, name)));

function refuseNestedRunes(body, source, lineOffset, theirs = new Set(), table = null) {
    const authors = (block) => authorsName(theirs, block);

    const called = (node, names, mine) =>
        node.value instanceof $B.ast.Call &&
        node.value.func instanceof $B.ast.Name &&
        names.has(node.value.func.id) &&
        !mine(node.value.func.id);

    const isScope = (node) =>
        node instanceof $B.ast.FunctionDef || node instanceof $B.ast.AsyncFunctionDef || node instanceof $B.ast.ClassDef;

    const scoped = (statements, block) => {
        const mine = authors(block);

        for (const node of statements) {
            refuseBareMarker(node, source, lineOffset, mine);

            const spelling =
                decoratorSpelling(node, mine) ||
                (((node instanceof $B.ast.Assign || node instanceof $B.ast.AnnAssign) && called(node, RUNE_NAMES, mine)) ||
                (node instanceof $B.ast.Expr && called(node, STATEMENT_RUNES, mine))
                    ? `${node.value.func.id}()`
                    : null);

            if (spelling) {
                throw refuse(
                    `svelthon — a rune belongs at the top level of the module, and ` +
                        `\`${spelling}\` is only read there (${source}:${node.lineno + lineOffset})`,
                    source,
                    node.lineno + lineOffset
                );
            }

            const inner = isScope(node) ? table?.blockOf(node) : block;

            for (const key of BODIES) if (node[key]) scoped(node[key], inner);
        }
    };

    // What a `def` or a `class` holds, and what a block of the module holds: an
    // `if`, a loop, a `try`, a `with` or a `match` runs or not, and a rune is
    // wired whether it ran or not. At the top level these are the mechanism
    // itself, since `x => expr` compiles to `x = derived(lambda: …)`.
    for (const node of body) {
        refuseBareMarker(node, source, lineOffset, authors(null));

        if (isScope(node)) {
            scoped(node.body || [], table?.blockOf(node));
            continue;
        }

        for (const key of BODIES) if (node[key]) scoped(node[key], null);
    }
}

// The call spellings of the markers are read in one place each: the whole value
// of an assignment, `twice = derived(…)`, annotated or not, and `inspect(…)` as
// a statement of its own. Anywhere else the call declares nothing and the decorator it stands
// for is the identity at run time, so `print(effect(…))` would never run; and
// `watch = inspect(count)` or `twice = derived(count * 2)` hand a value where a
// function is read, which would raise a bare `TypeError` later, on another
// line.
const CALLED_MARKERS = new Set(['derived', 'effect', 'inspect', 'inspect_with', 'export']);
const SHORT_FORM = {
    derived: 'the short form is `name => expression`',
    effect: 'the short form is `=> expression`',
    export: 'decorate a `def` with `@export`'
};
// What cannot be a function, whatever the names in it are bound to.
const NOT_CALLABLE = [
    'Constant', 'BinOp', 'UnaryOp', 'BoolOp', 'Compare', 'JoinedStr', 'List', 'Tuple', 'Dict', 'Set',
    'ListComp', 'SetComp', 'DictComp', 'GeneratorExp'
];

const markerCalled = (node) => {
    if (!(node instanceof $B.ast.Call)) return null;
    const { func } = node;
    if (func instanceof $B.ast.Name && CALLED_MARKERS.has(func.id)) return func.id;
    if (func instanceof $B.ast.Attribute && func.value instanceof $B.ast.Name && func.value.id === 'effect') return 'effect';
    return null;
};

// `theirs` names what the author took, an `importjs {inspect}` among them; and
// a name the function the call is in binds is the author's too (`authorsName`).
function refuseMisplacedMarkers(body, source, lineOffset, theirs, component, table = null) {
    walkScoped(body, (node, scope, line, parent) => {
        const mine = authorsName(theirs, scope === null ? null : table?.blockOf(scope));
        const at = line + lineOffset;
        const fail = (sentence) => {
            throw refuse(`svelthon — ${sentence} (${source}:${at})`, source, at);
        };

        // `bindable(…)` declares a two-way prop, read only as the whole value of
        // an annotated name at the top level of a component's script, as Svelte
        // reads `$bindable()` only in `$props()` (`bindable_invalid_location`).
        // Anywhere else it was the identity, and the parent's value never
        // reached the name.
        if (
            node instanceof $B.ast.Call &&
            node.func instanceof $B.ast.Name &&
            node.func.id === 'bindable' &&
            !mine('bindable') &&
            !(component && parent instanceof $B.ast.AnnAssign && parent.value === node && parent.target instanceof $B.ast.Name && body.includes(parent))
        ) {
            fail(
                `\`bindable(…)\` declares a two-way prop, and is read only as the whole value of an annotated name ` +
                    `at the top level of a component's script, \`value: str = bindable()\`, as Svelte reads ` +
                    `\`$bindable()\` only in \`$props()\``
            );
        }

        const marker = markerCalled(node);
        if (marker === null || mine(marker)) return;
        // An annotated assignment is an assignment, `total: int = derived(…)`
        // read as `total = derived(…)` is, and answers to the same checks.
        const assigned =
            (parent instanceof $B.ast.Assign || parent instanceof $B.ast.AnnAssign) && parent.value === node;

        if (!assigned && !(parent instanceof $B.ast.Expr)) {
            fail(`\`${marker}(…)\` is read only as the whole value of an assignment; inside another expression it declares nothing`);
        }

        // Every `inspect(…)` of a component the rewrite read is an assignment
        // by now, so one still standing as a statement is one it did not: a
        // call sharing its line with another statement, wired to nothing.
        if (component && parent instanceof $B.ast.Expr && (marker === 'inspect' || marker === 'inspect_with')) {
            fail(`\`${marker}(…)\` is read as a statement on lines of its own; sharing one, it is wired to nothing`);
        }

        if (!assigned) return;

        const generated = (parent.targets ?? [parent.target]).every((one) => one instanceof $B.ast.Name && one.id.startsWith('__'));

        if ((marker === 'inspect' || marker === 'inspect_with') && !generated) {
            fail(`\`${marker}(…)\` is a statement of its own, \`${marker}(values)\`; assigned, it is handed values where it reads a function`);
        }

        const [first] = node.args;

        if (first !== undefined && NOT_CALLABLE.some((one) => first instanceof $B.ast[one]) && SHORT_FORM[marker]) {
            fail(`\`${marker}(…)\` takes a function, and is handed a value here; ${SHORT_FORM[marker]}`);
        }
    });
}

// The two assignments that are declarations to the compiler rather than data to
// the module. Both are read off the AST, and neither is state.
const DIRECTIVES = new Set(['__all__', '__js__']);

// The calls that declare what a name is, in their call spelling.
const MARKERS = ['derived', 'effect', 'inspect', 'inspect_with', 'export'];

// The words of the markers a declaration calls, `derived` and `effect` with its
// `pre` and `root`, where the analysis reads a declaration: the whole value of
// an assignment at the top of the module, or a decorator of a `def` there. Each
// statement holding one is numbered, in the order of the source, its `mark`.
//
// The JavaScript reads each of those words as a marker of its own statement
// (`translate`, `__brycomp_pybridge.rune`): the binding of a declaration is the first
// write of its name once its own marker has run (`__brycomp_pybridge.declaration`).
// Any other `derived`, an alias, `globals()["derived"]`, is the identity, and
// marks nothing: counted, an alias called once made every declaration after it
// take what a `:=` wrote before its binding for its body.
const RUNE_MARKERS = new Set(['derived', 'effect']);
const EFFECT_MOMENTS = new Set(['pre', 'root']);

function runeMarkerWords(body, theirs) {
    const $B = globalThis.__BRYTHON__;
    const word = (one) =>
        one instanceof $B.ast.Name && RUNE_MARKERS.has(one.id) && !theirs(one.id)
            ? one
            : one instanceof $B.ast.Attribute &&
                one.value instanceof $B.ast.Name &&
                one.value.id === 'effect' &&
                EFFECT_MOMENTS.has(one.attr) &&
                !theirs('effect')
              ? one.value
              : null;
    const found = [];

    for (const node of body) {
        const words =
            node instanceof $B.ast.Assign || node instanceof $B.ast.AnnAssign
                ? [node.value instanceof $B.ast.Call ? word(node.value.func) : null]
                : node instanceof $B.ast.FunctionDef || node instanceof $B.ast.AsyncFunctionDef
                  ? node.decorator_list.map(word)
                  : [];
        const own = words.filter((one) => one !== null);

        if (own.length) found.push({ node, words: own, mark: found.length + 1 });
    }

    return found;
}

// The name the JavaScript reads for the marker of statement `mark`, whichever
// of `derived` and `effect` the statement wrote.
const markerName = (mark) => `__brycomp_R${mark.toString(36)}`;

// The markers the JavaScript reads in place of `derived` and `effect` at each
// declaration, published as helpers are, no name of the module's own.
const markerBindings = (c) =>
    Array.from(
        { length: c.marked },
        (_, at) => `__brycomp_bind(__brycomp_proto, '${markerName(at + 1)}', () => __brycomp_pybridge.rune(${at + 1}), undefined, undefined, false);`
    );

// The names JavaScript gives the module, an `importjs` and its `<script
// module>` alike, under the names Python reads them by, their NFKC form: the
// author's, never a marker of Svelthon's nor a name a helper of it may take.
const foreignNames = (names) => new Set(names.map(pythonName));

// The text the JavaScript is compiled from (Brycomp's `host.translate`): the
// author's, each marker word of a declaration spelled for its statement.
//
// The word as the author spelled it, which Python reads by its NFKC form:
// `ｄｅｒｉｖｅｄ`, `eﬀect` or `𝒅𝒆𝒓𝒊𝒗𝒆𝒅` is `derived` or `effect`, in fewer
// or more characters. The marker's name is written over the whole spelling and
// filled with spaces, which Python reads before `(`, `.pre` or the end of a
// decorator, so that every column of the line stays where it stood; and each
// line from its end, should a name ever be longer than a spelling of five
// characters, the shortest of `effect`'s. Compared with the AST's name by its
// own text, the marker of `eﬀect` was refused as not where its line said.
function translateMarkers(text, tree, names) {
    const foreign = foreignNames(names);
    const found = runeMarkerWords(tree.body, (one) => foreign.has(one));

    if (found.length === 0) return text;

    const lines = text.split('\n');
    const words = found
        .flatMap(({ words: own, mark }) => own.map((one) => ({ one, mark })))
        .sort((left, right) => right.one.lineno - left.one.lineno || right.one.col_offset - left.one.col_offset);

    for (const { one, mark } of words) {
        const line = lines[one.lineno - 1];
        const spelled = line.slice(one.col_offset, one.end_col_offset);

        if (spelled.normalize('NFKC') !== one.id) {
            throw new Error(`svelthon — the marker \`${one.id}\` is not where its line says, line ${one.lineno}`);
        }

        lines[one.lineno - 1] =
            line.slice(0, one.col_offset) + markerName(mark).padEnd(spelled.length, ' ') + line.slice(one.end_col_offset);
    }

    return lines.join('\n');
}

// `theirs` names what the author imported from JavaScript, an `importjs
// {inspect}` among them: a call to it is theirs, and its value is data.
function surface(body, theirs = new Set()) {
    const mine = (name) => theirs.has(name);
    const marked = (node, name) => !mine(name) && isCallTo(node, name);
    const props = [];
    const bindables = [];
    const defaulted = [];
    // Without a prototype: a prop named `constructor` or `toString` found
    // Object's own there, and wrote its source as its default.
    const literals = Object.create(null);
    const ambiguous = [];
    const annotatedAt = Object.create(null);
    const state = [];
    const funcs = [];
    const classes = [];
    const deriveds = [];
    const effects = [];
    const inspects = [];
    const seen = new Set();
    // Names the author wrote and the compiler cannot emit: a JavaScript reserved
    // word makes an invalid `let export = …`. They are dropped, but they were
    // still *declared*, and the locked-name check has to see them, otherwise
    // redefining `export` would be the one silent case left.
    const reserved = [];

    // A rune or `@export` on a name the module already declared, with the line
    // it is written on. The first declaration decides what a name is, so the
    // marker would be read and dropped; it is refused instead.
    const remarked = [];

    // Every name the module binds, whatever the spelling, and *only* to be
    // recognised as taken.
    //
    // The buckets above answer "what is reactive here": an assignment, however
    // it is written, including a walrus, a `global` in a function, a `for`
    // target, a `with … as`, a `match` capture and an import, each of which
    // binds a name of the module to a value as `=` does. A class is declared,
    // not state, and neither is an `except … as`, which Python unbinds when the
    // handler ends.
    //
    // But three other rules read the same list, and for them the question is not
    // "is it reactive", it is "did the author take this word":
    //
    //   1. an injected helper is skipped where the author has a name of that
    //      spelling, so the author's `date` is theirs (and `bind()` writes an
    //      own property besides, belt as well as braces);
    //   2. a JavaScript name from `<script module>` is published the same way,
    //      with the same filter;
    //   3. `refuseLocked` refuses the six words of the dialect, `effect = 0` and
    //      `for effect in …` alike, whatever binds the word.
    //
    // Recorded outside `seen`, so it never competes with a real declaration: a
    // name that is both a `def` and a loop target is still the `def`.
    const bound = [];

    // Whether a `from m import *` binds names here that no statement lists: the
    // runtime gives them their accessors when the import runs (`starred`).
    let starred = false;

    // Where each name was written. Every module-level binding goes through
    // `bind`, whatever statement made it, so one line here answers for all of
    // them, and `refuseLocked` can say which line took one of Svelthon's words
    // instead of naming the file and leaving the reader to search.
    //
    // The first binding wins, the way the refusal reads: an author who writes
    // `effect` twice is told about the first one.
    const lines = new Map();
    let statement;

    const bind = (name) => {
        if (typeof name !== 'string' || !name) return;

        bound.push(name);

        if (!lines.has(name) && typeof statement === 'number') lines.set(name, statement);
    };

    // A name the module assigns a value to, claimed as state the way a plain
    // `x = …` claims one.
    const claim = (name) => {
        if (typeof name !== 'string' || !name || !take(name)) return;

        bind(name);
        state.push(name);
    };

    // The names a `match` pattern captures: `MatchAs` and `MatchStar` bind
    // their `name`, `MatchMapping` its `**rest`, and the others hold patterns.
    const captures = (pattern) => {
        if (!pattern || typeof pattern !== 'object') return;
        if (pattern instanceof $B.ast.MatchAs || pattern instanceof $B.ast.MatchStar) claim(pattern.name);
        if (pattern instanceof $B.ast.MatchMapping) claim(pattern.rest);

        captures(pattern.pattern);
        for (const one of [...(pattern.patterns || []), ...(pattern.kwd_patterns || [])]) captures(one);
    };

    // A target is a name, or a tuple or list of them, nested to any depth:
    // `a, (b, c) = …` is one statement binding three names, each of them state.
    // A `*rest` wraps its name in a `Starred`, which is why the value is
    // followed too.
    const unpacked = (node) => {
        if (!node) return;
        if (node instanceof $B.ast.Starred) return unpacked(node.value);
        if (node instanceof $B.ast.Name) return claim(node.id);

        for (const one of node.elts || []) unpacked(one);
    };

    // `(x := 1)` binds wherever an expression may be written, so it is the one
    // form that cannot be found by looking at statements. Walked over every
    // field rather than over `BODIES`, since a walrus lives in an `if` test, a
    // call's arguments, a comprehension. Stops at a `def` and a `class`, which
    // are scopes of their own and where the rest of this function stops too.
    // Brython's nodes carry a `parent` back up the tree, so a walk over every
    // field is a walk in circles without this.
    const walked = new WeakSet();

    const walruses = (node) => {
        if (!node || typeof node !== 'object') return;
        if (walked.has(node)) return;
        walked.add(node);

        if (Array.isArray(node)) return node.forEach(walruses);

        // A `def`'s body and a `class`'s are scopes of their own; what they
        // evaluate where they are written, in the module's, is not: the
        // decorators, a `def`'s defaults, a class's bases and keywords.
        if (node instanceof $B.ast.FunctionDef || node instanceof $B.ast.AsyncFunctionDef) {
            walruses(node.decorator_list);
            walruses(node.args.defaults);
            walruses(node.args.kw_defaults);
            return;
        }
        if (node instanceof $B.ast.ClassDef) {
            walruses(node.decorator_list);
            walruses(node.bases);
            walruses(node.keywords);
            return;
        }

        // A lambda's body is its own scope; its defaults are read where it is
        // written, in the module's.
        if (node instanceof $B.ast.Lambda) {
            walruses(node.args.defaults);
            walruses(node.args.kw_defaults);
            return;
        }

        if (node instanceof $B.ast.NamedExpr) {
            statement = node.lineno;
            unpacked(node.target);
        }

        for (const key of Object.keys(node)) walruses(node[key]);
    };

    const take = (name) => {
        if (seen.has(name)) return false;
        if (JS_RESERVED.has(name)) {
            // The line as well, because this list is refused now rather than
            // dropped, and a refusal that cannot say where is half a refusal.
            // An `Assign` reaches `take` before `bind`, so a reserved name never
            // goes through the recording below it.
            if (!lines.has(name) && typeof statement === 'number') lines.set(name, statement);

            reserved.push(name);
            return false;
        }
        seen.add(name);
        return true;
    };

    // `total: int = derived(lambda: …)`, a marker under an annotation: what
    // TypeScript's `let total: number = $derived(…)` is to Svelte, a derived
    // with a type. The annotation describes the value and the marker says what
    // the name is, so it is read as the assignment it annotates, and not as a
    // prop whose default would be the lambda itself.
    const annotatedMarker = (node) =>
        node instanceof $B.ast.AnnAssign &&
        node.target instanceof $B.ast.Name &&
        MARKERS.some((one) => marked(node, one));

    // The number of the statement whose marker a declaration calls
    // (`runeMarkerWords`).
    const marks = new Map(runeMarkerWords(body, mine).map((one) => [one.node, one.mark]));

    const visit = (statements) => {
        for (const node of statements) {
            statement = node.lineno;

            if (node instanceof $B.ast.Assign || annotatedMarker(node)) {
                for (const target of node.targets ?? [node.target]) {
                    // `__all__` and `__js__` are read off the AST by
                    // `declaredExports` and `declaredJsImports`, and read is all
                    // they are for. Left in the buckets they became module
                    // state: a `.svelte.py` published `store.__all__` with a
                    // revision signal, a bump and a read behind it, which is
                    // generated machinery for a compiler directive.
                    if (target instanceof $B.ast.Name && DIRECTIVES.has(target.id)) continue;

                    // `a, b = 0, 0` binds two names of the module, and a name of
                    // the module is state: each one gets its signal, as it would
                    // written on a line of its own.
                    if (!(target instanceof $B.ast.Name)) {
                        unpacked(target);
                        continue;
                    }

                    const called = MARKERS.find((one) => marked(node, one));
                    if (called !== undefined && seen.has(target.id)) {
                        remarked.push({ name: target.id, spelling: `${called}()`, line: node.lineno });
                    }

                    if (!take(target.id)) continue;

                    bind(target.id);

                    // `x => expr` arrives here as `x = derived(lambda: expr)`, and
                    // `=> expr` as `__brycomp_effect_0 = effect(lambda: expr)`. The emission
                    // below needs no special case for either: it already writes
                    // `$derived.by(() => __brycomp_fn_x())` and `$effect(() => __brycomp_fn_x())`,
                    // and a lambda answers a call exactly as a `def` does.
                    if (marked(node, 'derived')) deriveds.push({ name: target.id, arity: 0, mark: marks.get(node) });
                    else if (marked(node, 'effect')) effects.push({ name: target.id, arity: 0, mark: marks.get(node) });
                    else if (marked(node, 'inspect')) inspects.push({ name: target.id, arity: 0 });
                    // The callable comes first, so the emission takes it off the
                    // front of the evaluated list rather than out of the source.
                    else if (marked(node, 'inspect_with'))
                        inspects.push({ name: target.id, arity: 0, logger: true });
                    // `focus = export(lambda: field.focus())`, the call form of
                    // `@export`, and the shape their own `export const focus =
                    // () => …` has: every marker answers to both spellings. The
                    // arity comes off the lambda, since unlike a derived or an
                    // effect an exported function is called with arguments.
                    else if (marked(node, 'export'))
                        funcs.push({
                            name: target.id,
                            arity: arityOf(node.value.args?.[0]?.args),
                            exported: true
                        });
                    else state.push(target.id);
                }
            } else if (node instanceof $B.ast.AnnAssign) {
                // An annotation is a declaration of interface, like a dataclass
                // field: `name: str` is a prop, `count: int = 0` a prop with a
                // default. A bare assignment stays internal state.
                if (node.target instanceof $B.ast.Name) bind(node.target.id);
                // `bindable(…)` is the marker unless the author imported a
                // `bindable` of their own, which computes the default like any
                // other call, as `derived` and `effect` above.
                if (node.target instanceof $B.ast.Name && take(node.target.id)) {
                    const bindable = marked(node, 'bindable');

                    (bindable ? bindables : props).push(node.target.id);

                    // A default declared, as Svelte reads one off `$bindable(…)`:
                    // `name: str`, `bindable()` and `None` declare none.
                    const value = bindable ? node.value.args[0] : node.value;

                    if (value != null && !(value instanceof $B.ast.Constant && value.value === $B.builtins.None)) {
                        defaulted.push(node.target.id);

                        // A literal, which the props destructure as one, as
                        // Svelte reads `{ amount = 0.25 }`: eagerly, the
                        // child's write while the parent passes nothing taken
                        // for the default, where Svelte reads any other
                        // default lazily. A float its number, `1.0` the `1` it
                        // crosses as, which its default's box gives back to
                        // Python as the float.
                        const literal = value instanceof $B.ast.Constant ? value.value : undefined;
                        const float = literal?.ob_type === $B.builtins.float;
                        const number = float ? literal.value : literal;

                        if (typeof literal === 'string' || typeof literal === 'boolean') literals[node.target.id] = JSON.stringify(literal);
                        else if (typeof number === 'number' && Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number))) {
                            literals[node.target.id] = String(number);
                        }

                        // And whether a value a parent passes may cross as the
                        // default does, which Python then could not tell from
                        // it: `1` and the default `1.0`, or whatever a default
                        // computed crosses as.
                        if (literals[node.target.id] === undefined || (float && Number.isInteger(number))) ambiguous.push(node.target.id);
                    }

                    // The line whose write declares the default: any other
                    // write of the body overrides the prop, as Svelte's does.
                    if (node.value != null) annotatedAt[node.target.id] = node.lineno;
                }
            } else if (
                // `async def` is a different AST node, and an async handler is a
                // function all the same.
                node instanceof $B.ast.FunctionDef ||
                node instanceof $B.ast.AsyncFunctionDef
            ) {
                bind(node.name);

                const decorated = decoratorSpelling(node, mine) ?? (hasDecorator(node, 'export', mine) ? '@export' : null);
                if (decorated !== null && seen.has(node.name)) {
                    // The decorator's own line: it is the marker being refused.
                    const line = Math.min(node.lineno, ...node.decorator_list.map((one) => one.lineno));
                    remarked.push({ name: node.name, spelling: decorated, line });
                }

                if (!take(node.name)) continue;

                // @derived turns a function into a value: Python reads the name and
                // gets the result, exactly like a property. @effect re-runs it
                // whenever something it read has changed, and @effect.pre does the
                // same before the DOM is updated rather than after.
                const pre = hasDottedDecorator(node, 'effect', 'pre', mine);
                const root = hasDottedDecorator(node, 'effect', 'root', mine);
                const entry = {
                    name: node.name,
                    arity: arityOf(node.args),
                    mark: marks.get(node),
                    ...(pre ? { pre: true } : {}),
                    ...(root ? { root: true } : {}),
                    // `@export` leaves the function where it was: it is an
                    // ordinary function that is *also* reachable from a parent
                    // holding the instance.
                    ...(hasDecorator(node, 'export', mine) ? { exported: true } : {})
                };
                const bucket = hasDecorator(node, 'derived', mine)
                    ? deriveds
                    : hasDecorator(node, 'effect', mine) || pre || root
                      ? effects
                      : funcs;

                bucket.push(entry);
            } else if (node instanceof $B.ast.ClassDef) {
                // A class is a scope, so nothing inside it is module state, and
                // the descent stops here. The *name* is still the author's.
                bind(node.name);
                if (!classes.includes(node.name)) classes.push(node.name);
            } else {
                // A block is not a scope in Python: a name bound inside `if`,
                // `for`, `try`, `with` or `match` belongs to the module exactly
                // as one written at the left margin does. `def` and `class` are
                // the real scopes, both are taken by name above, and neither is
                // descended into. An `except` handler and a `match` case arrive
                // here as statements of their own and recurse the same way.
                //
                // `for x in …`, `x += 1`, `with a() as x, b() as y:` and
                // `except … as x` assign a value to a name of the module, so it
                // is state. The handler's ends as a `del` ends one, and reads
                // in the markup as a deleted name does.
                unpacked(node.target);
                claim(node.name);

                for (const item of node.items || []) unpacked(item.optional_vars);

                // `import json`, `from m import a as b`: the name is bound to what
                // the import found, as `=` binds it, so it is state, and a list
                // imported from a module and appended to repaints the page as
                // `values = values` beside it did. An alias is the name when
                // there is one; a dotted `import a.b` binds `a`; `*` names
                // nothing. A `global` written at the top binds nothing itself.
                for (const alias of node.names || []) {
                    if (typeof alias === 'string') bind(alias);
                    else if (alias.name !== '*') claim(alias.asname || alias.name?.split('.')[0]);
                    else starred = true;
                }

                // `case {"amount": amount}:`, `case [x, *rest]:`, `case P(x=y)
                // as p:` assign their captures in the module too. A value
                // pattern, `case Colour.RED:`, refers to a name and binds none.
                captures(node.pattern);

                for (const key of BODIES) if (node[key]) visit(node[key]);
            }
        }
    };

    visit(body);

    // A `global x` written inside a function creates a module name that no
    // statement at module level declares, and a name of the module is state.
    // Walked over the whole tree, since the point of `global` is that it is
    // written where the descent above stops.
    //
    // Except a name JavaScript imports, which the `global` only reads: it stays
    // the import, and a binding of it is refused (`refuseBoundImports`).
    const globals = (statements) => {
        for (const node of statements) {
            if (node instanceof $B.ast.Global) {
                statement = node.lineno;

                for (const name of node.names || []) {
                    if (theirs.has(name)) continue;

                    bind(name);
                    if (take(name)) state.push(name);
                }
            }

            for (const key of BODIES) if (node[key]) globals(node[key]);
        }
    };

    globals(body);
    walruses(body);

    return { props, bindables, defaulted, literals, ambiguous, annotatedAt, state, funcs, classes, deriveds, effects, inspects, reserved, bound, lines, remarked, starred };
}

// The names the emitted script gives to what it generates. Pure functions of the
// author's name. `markup.js` writes calls to the same spellings, and
// `tests/generated-names.test.js` holds the two files to them.
const fn = (name) => `__brycomp_fn_${name}`;

// The variable a plain module holds a name's value in. Under the name itself,
// it was what SvelteKit took for the export of that name in a remote module,
// which it rewrites into a constant when the function is prerendered, and the
// body's write to it stopped the build (`ILLEGAL_REASSIGNMENT`).
const held = (name) => `__brycomp_var_${name}`;

// The JavaScript name of a `def`'s wrapper in a rune script: its own, unless it
// is a rune's. Svelte reads `$state` as a subscription to a store once the script
// binds `state` to an ordinary value, so a wrapper named `state` would turn
// every `$state.raw` of the component into a read of a store declared further
// down, and one named `props` would do the same to `$props()`. A cell is
// declared by a rune and is not read that way. Exported under its own name.
// The runes are the host's list (`HOST.runes`), the one a JavaScript import
// named like one is held under another variable by.
const wrapperName = (name) => (HOST.runes.includes(name) ? `__brycomp_def_${name}` : name);
// And a prop's variable, its key in the props still the name.
const bindableVariable = (name) => (HOST.runes.includes(name) ? `__brycomp_prop_${name}` : name);
// A prop's last scalar written by Python, beside the number Svelte was handed
// for it (`handOver`), and the default it declares, which Svelte reads when
// the parent leaves it `undefined`.
const crossed = (name) => `__brycomp_crossed_${name}`;
const bindableDefault = (name) => `__brycomp_declared_${name}`;
// What the parent passes it, `undefined` when nothing, read past the fallback.
const passed = (name) => `__brycomp_passed_${name}`;
// Read where Python needs it: a default that may cross as the parent's value
// does (`ambiguous`), and a write of the module's, which holds until the parent
// passes a value (`unproxied`). A custom element's page passes none Python reads.
const readsPassed = (c, b) =>
    c.plainProps.includes(b)
        ? (c.defaulted.includes(b) && c.ambiguous.includes(b)) || (!c.element && c.written.has(b))
        : !c.element && (c.defaulted.includes(b) || c.written.has(b));
// What a prop the module writes holds, as Python last read or wrote it, which
// a write of the same value hands back to Svelte.
const seenOf = (name) => `__brycomp_seen_${name}`;
// What `$effect.root` hands back. Python reads the decorated name and gets
// this, exactly as JavaScript reads `const destroy = $effect.root(…)`, and
// the name belongs to the destructor on both sides.
const destroyer = (name) => `__brycomp_root_${name}`;
// What an effect's name holds once a write other than its declaration's has
// reached it, boxed, so that `del`, which writes `undefined`, is told from no
// write at all. The effect keeps the body it was declared with, as Python
// keeps the function a decorator registered when the name is bound again.
const named = (name) => `__brycomp_named_${name}`;
// Whether a derived's declaration has bound its body: until then the name
// reads what it holds through its cell, and not through Svelte's derived, which
// on a server keeps the first value read from it.
const installed = (name) => `__brycomp_installed_${name}`;
// What an instance's `@export` hands a parent, the function the name holds.
const api = (name) => `__brycomp_api_${name}`;

// A write to a rune's name: the binding of its declaration installs its body,
// and any other is the name's, a write before the binding included
// (`__brycomp_pybridge.declaration`, `1`, `-1`, `0`). The setter is a `function`,
// whose `this` is the namespace written.
//
// A derived's is Svelte's write to its derived, `doubled = 99`: the name holds
// the value until something its body read changes, then its result again.
// With no body to come back to, before its binding, once `del` removed it, or
// in a plain module, which follows nothing, it holds the value for good. `del`
// writes `undefined`, which leaves no body, and runs nothing. Taken for a
// body, 99 was called at the next read.
const declaration = (one) => `__brycomp_pybridge.declaration(this, '${one.name}', ${one.mark})`;

// What a cell holds as itself, kept beside it and written with it. Svelte hands
// a cleanup run before the batch that wrote a state ends what the state held
// before, and a cell is born `undefined`: a cleanup run before the first flush,
// a root stopped as it is made or a pre effect unmounted at once, whichever
// component's it is, read a name the body had bound as one not bound, raised
// NameError, or called `undefined`. Read off the cell when it holds nothing
// (`orHeld`): the two are written together, so only such a cleanup tells them
// apart, and no write pays for it. A state's and a function's is what `track`
// keeps on its `bump` (`stateRead`); a rune's body and what a write other than
// its declaration's gave an effect's name are kept here. Every read a cleanup
// may make goes through one of them: the name's value, the source `globals()`
// asks whether the name is bound, the setter's question, a store's getter.
const heldOf = (name) => `__brycomp_held_${name}`;
const namedHeld = (name) => `__brycomp_namedheld_${name}`;
const orHeld = (cell, held) => `(${cell} ?? ${held})`;
const stateRead = (name, cell) => orHeld(cell, `${bump(name)}.held`);
const cellRead = (name) => orHeld(fn(name), heldOf(name));
const cellWrite = (name, value) => `${fn(name)} = ${heldOf(name)} = ${value}`;
const namedRead = (name) => orHeld(named(name), namedHeld(name));
const namedWrite = (name, value) => `${named(name)} = ${namedHeld(name)} = ${value}`;

const derivedWrite = (d, plain = false) => {
    const write = (value) => (plain ? `${fn(d.name)} = ${value}` : cellWrite(d.name, value));
    const held = `${write(`() => ${NEXT_VALUE}`)};`;
    const bound = plain ? `${write(NEXT_VALUE)};` : `{ ${write(NEXT_VALUE)}; ${installed(d.name)} = true; }`;

    return (
        `if (${NEXT_VALUE} === undefined) ${write(NEXT_VALUE)};` +
        ` else { const __brycomp_at = ${declaration(d)}; if (__brycomp_at > 0) ${bound}` +
        (plain ? ` else ${held}` : ` else if (__brycomp_at < 0 || ${cellRead(d.name)} === undefined) ${held} else ${d.name} = ${NEXT_VALUE};`) +
        ` }`
    );
};

// An effect's is the name's alone (`named`), and the effect keeps its body: a
// body replaced was called at the effect's next run.
const effectWrite = (e) =>
    `if (${NEXT_VALUE} !== undefined && ${declaration(e)} > 0) { ${cellWrite(e.name, NEXT_VALUE)}; ${namedWrite(e.name, 'undefined')}; }` +
    ` else ${namedWrite(e.name, `{ value: ${NEXT_VALUE} }`)};`;

const effectName = (name) => `(${namedRead(name)} === undefined ? ${cellRead(name)} : ${namedRead(name)}.value)`;

// Whether the component's subscriptions have holders besides the component:
// a root effect, which lives until its destructor is called.
const releases = (c) => !c.store && SUBSCRIBING(c);
const holders = (c) => releases(c) && c.effects.some((e) => e.root);
// Second signal per name: a mutation bumps it without touching the value,
// so nothing is copied and the object keeps its identity.
// The instance's list of subscriptions, and whether it has any to make. A
// component that holds no state and no bindable never calls `track`, so it gets
// neither the list nor the teardown that empties it.
const SUBS = '__brycomp_subs';

const SUBSCRIBING = (c) =>
    c.state.length > 0 || c.funcs.length > 0 || c.bindables.length > 0 || c.starred;

// The revision of a name: Svelte's state beside the cell, which a change in
// place of what the cell holds moves (Brycomp's `bump`).
const rev = (name) => `__brycomp_rev_${name}`;

// The component script, one function per section.
//
// Each takes the same context object, what `compile()` read off the source,
// and hands back its lines. They are assembled in `componentSections` order,
// which is load-bearing in four places and asserted by `tests/sections.test.js`.

function preamble(c) {
    return [
        `import { init as __brycomp_init } from ${JSON.stringify(c.body)};`,
        // The bridge behind `__brycomp_truthy` and the three beside it. Imported under a
        // name no one would type: only generated code touches it, and `py` is a
        // name an author may want.
        `import { ${runtimeAliases(HOST, [
            'bind', '__brycomp_pybridge', 'jsGlobal', 'track', 'changesNothing', 'follow', 'followOwn', 'SHAPING', 'pyError',
            'pyDerive', 'pyRead', 'pyEvent', 'pyAttach', 'plainData', 'pyArg', 'pyData', 'pyComponent', 'pyExpression',
            'jsCall',
            'pyBind', 'NONE', 'helpers',
            ...(c.plainProps.includes('data') && routeComponent(c.source) ? ['routeData'] : []),
            ...(c.plainProps.some((one) => !c.written.has(one)) ? ['readOnlyProp'] : []),
            'directiveAction', 'directiveTransition', 'directiveAnimate',
            'plainScalar', 'storeMember', 'storeValue', 'invoke',
            ...(c.store ? ['pythonModule', 'storeTrack', 'storeHeld', 'storeShown', 'storeFacade'] : SUBSCRIBING(c) ? ['unsubscribe'] : []),
            // Each by the rule that decides the code it is imported for.
            ...(c.store && storeExports(c).length ? ['liveExport'] : []),
            ...(exportsApi(c) ? ['liveExport', 'exportedMember'] : []),
            ...(c.bindables.length ? ['unproxied', 'handOver'] : []),
            // Only an effect and `on_mount` hand a value back to be called
            // later, so only a component with one needs the name.
            ...(c.effects.length || c.lifecycle('on_mount') ? ['pyTeardown'] : []),
            ...(c.lifecycle('on_mount') || c.lifecycle('on_destroy') ? ['pyHook'] : []),
            ...(c.effects.some((e) => e.root) ? ['laterRoot'] : []),
            // Three that keep the spelling the markup pass emits, and the read
            // half of the dot, which `templateDots` writes, with the text of a
            // t-string it rewrote.
            'group', 'readAttr', 'restOf', 'unpackStarred', 'writeAttr', 'writeItem', 'pySlice', 'templateText',
            ...(c.templateLine === undefined ? [] : ['templateFrom']),
            ...(c.store ? [] : ['placeLines', 'assignName']),
            ...(c.jsImported.length ? ['readOnlyImport'] : [])
        ])} } from 'svelthon/bridge';`,
        ...c.jsImports.map((one) => jsImportLine(HOST, one)),
        // Under the engine's prefix like every other name it lends: the
        // author's names live in the same scope, and an `importjs { untrack }`
        // or a `def getContext()` of theirs is theirs.
        `import { ${['getContext as __brycomp_getContext', 'setContext as __brycomp_setContext', 'getAllContexts as __brycomp_getAllContexts']
            .concat(c.lifecycle('on_mount') || c.lifecycle('on_destroy') || c.bindables.length || exportsApi(c) ? ['untrack as __brycomp_untrack'] : [])
            .concat(c.lifecycle('on_destroy') || releases(c) ? ['onDestroy as __brycomp_onDestroy'] : [])
            .join(', ')} } from 'svelte';`,
        // The questions the runtime asks of Svelte (`bridgeHooks`): a plain
        // module has none. A component's are laid down in its `<script
        // module>` by the markup pass (`hooksInstalled` in svelthon.js), once,
        // in a scope that holds no instance's data: laid down here, at each
        // mount, they were functions of the instance's scope, which the
        // runtime keeps, and the last instance's props stayed alive once it
        // was gone. A store is a module, and has no instance to keep.
        ...(c.store ? bridgeHooks('__brycomp_pybridge') : []),
        // What marks a state of Svelte's own, which `$state` looks for in the
        // probe it is handed (`stateOwned`).
        `let __brycomp_stateProbe = $state(__brycomp_pybridge.stateProbe());`,
        ``
    ];
}

function declarations(c) {
    const defaulted = c.bindables.filter((b) => c.defaulted.includes(b));

    return [
        ...(c.bindables.length
            ? [
                  // Svelte's own fallback: a bindable prop the parent leaves
                  // `undefined` reads the default it declares, bound or passed,
                  // and one the child itself wrote `undefined` without a parent
                  // that binds it reads `undefined`. The default is the one
                  // init() writes, after Svelte asks, so Svelte reads it from a
                  // state, lazily, as it reads any default that is not a
                  // literal. It is the default as it crosses (`handOver`), the
                  // form a custom element's reader is handed and one Svelte's
                  // proxy leaves alone, kept beside the Python value, which
                  // Python reads while the parent passes nothing (`passed`).
                  // A custom element's page passes no parent's value Python
                  // can read, so the element reads it whenever the prop holds
                  // that crossing, as it read a value init() handed over.
                  // A prop that declares none, or `None`, has none, as
                  // `$bindable()` and `$bindable(undefined)` have none.
                  ...(defaulted.length ? [`class __brycomp_Declared { value = $state.raw(); py = undefined; }`] : []),
                  ...defaulted.map((b) => `const ${bindableDefault(b)} = new __brycomp_Declared();`),
                  // A plain prop destructured plain (`plainProps`), its default
                  // the literal written when it is one (`literals`). And what
                  // the parent passes it read beside, where Python needs it
                  // (`readsPassed`): before it, so that the accessor a custom
                  // element publishes is the one that reads the default.
                  `let { ${c.bindables
                      .map((b) => [b, b === bindableVariable(b) ? b : `${b}: ${bindableVariable(b)}`])
                      .map(([b, bound]) =>
                          c.plainProps.includes(b)
                              ? `${readsPassed(c, b) ? `${b}: ${passed(b)}, ` : ''}${bound}` +
                                (defaulted.includes(b) ? ` = ${c.literals[b] ?? `${bindableDefault(b)}.value`}` : '')
                              : `${bound} = $bindable(${defaulted.includes(b) ? `${bindableDefault(b)}.value` : ''})` +
                                (readsPassed(c, b) ? `, ${b}: ${passed(b)}` : '')
                      )
                      .join(', ')} } =` + ` $props();`,
                  ...c.bindables.flatMap((b) => [
                      `let ${crossed(b)} = null;`,
                      ...(c.plainProps.includes(b) && c.written.has(b) ? [`let ${seenOf(b)};`] : []),
                      `let ${rev(b)} = $state.raw(0);`,
                      `const ${bump(b)} = () => { ${rev(b)} += 1; };`
                  ]),
                  // The module body applies the annotation's default by writing
                  // to the name, and that write is the default, which travels
                  // up to no parent (`declaring`).
                  undeclared(c),
                  ``
              ]
            : []),
        ...c.state.flatMap((n) => stateCell(HOST, n, n)),
        // A `def`'s cell is a state cell: a decorator or a later line may put a
        // list there, and its mutations are followed as any name's are.
        ...c.funcs.flatMap((f) => stateCell(HOST, f.name, fn(f.name))),
        ...c.inspects.flatMap((i) => [`let ${fn(i.name)} = $state.raw(undefined);`, `let ${heldOf(i.name)};`]),
        ...c.effects.flatMap((e) => [
            `let ${fn(e.name)} = $state.raw(undefined);`,
            `let ${heldOf(e.name)};`,
            `let ${named(e.name)} = $state.raw(undefined);`,
            `let ${namedHeld(e.name)};`,
            ...(e.root ? [`let ${destroyer(e.name)} = ${RUNTIME.laterRoot}();`] : [])
        ]),
        // A @derived name reads as its result, on both sides. The body runs
        // inside $derived.by, and every global it touches goes through a
        // namespace accessor, so Svelte discovers the dependencies by itself.
        // Written by `let`, since a write to the name is Svelte's own write to
        // its derived (`authorBindings`).
        ...c.deriveds.flatMap((d) => [
            `let ${fn(d.name)} = $state.raw(undefined);`,
            `let ${heldOf(d.name)};`,
            `let ${installed(d.name)} = false;`,
            `let ${d.name} = $derived.by(${RUNTIME.pyDerive}(() => __brycomp_invoke(${cellRead(d.name)}), ${JSON.stringify(`${d.name}() — ${c.source}`)}));`
        ]),
        // Which containers this instance signed onto, so it can sign off when
        // it goes. A container reached through a store outlives the components
        // that read it, and `track` only ever added.
        //
        // A store has no list, and that is the rule rather than an omission: its
        // own subscription is the module's, it is made once and it lasts as long
        // as the page does.
        //
        // On a server a component renders once and nothing follows it after,
        // and a render that fails is never closed: its list is closed from the
        // start (`unsubscribe`), so it signs onto nothing.
        //
        // In a browser the list is let go once, when the instance goes
        // (`__brycomp_leave`), and the way it goes is laid down before anything can
        // fail. A construction that raises, in the script, the template or an
        // effect, is torn down by its boundary before any `onDestroy` has run,
        // since Svelte's runs as a deferred effect: an effect run at once
        // (`$effect.pre`) leaves its teardown in place from the start.
        //
        // A server is told as Svelte tells it (`__brycomp_pybridge.browser`), and not by
        // the `document` it lacks: one that has one, a DOM laid down for a
        // library or a test run under jsdom, kept a list for every render. And
        // the list goes when a render closes too, as Svelte calls `onDestroy`
        // then.
        //
        // A root outlives the component and reads the same names, so with roots
        // the list goes when the last of them lets go: the component gone and
        // every root destroyed, each root counting itself in when it starts.
        ...(releases(c)
            ? [
                  `const ${SUBS} = [];`,
                  `if (!__brycomp_pybridge.browser) __brycomp_unsubscribe(${SUBS});`,
                  ...(holders(c)
                      ? [`let __brycomp_holders = 1;`, `const __brycomp_release = () => { if (--__brycomp_holders === 0) __brycomp_unsubscribe(${SUBS}); };`]
                      : []),
                  `let __brycomp_gone = false;`,
                  `const __brycomp_leave = () => { if (__brycomp_gone) return; __brycomp_gone = true; ${holders(c) ? '__brycomp_release();' : `__brycomp_unsubscribe(${SUBS});`} };`,
                  `$effect.pre(() => __brycomp_leave);`,
                  `__brycomp_onDestroy(__brycomp_leave);`
              ]
            : []),
        ``
    ];
}

// What a compiled template expression calls, and only a `.svelte` has one: a
// `.svelte.py` holds signals but no markup, exactly as a plain `.py` holds
// neither.
function templateBridge(c) {
    if (c.store) return [];

    return [
        `const ${CALLS.event} = (fn) => __brycomp_pyEvent(fn);`,
        `const ${CALLS.attach} = (fn) => __brycomp_pyAttach(fn);`,
        // What an `{#each}` walks, declared beside it by the markup, `{const
        // __brycomp_rows_… = __brycomp_collection(…)}` read as `{#each __brycomp_rows_…() as row}`:
        // the iterable evaluated in a derived, as Svelte evaluates a block's
        // collection, so a write made while the template walks is refused
        // there too, and wrapped, so a list changed in place, the same object,
        // still reaches the effect placed before the block, which
        // moves the block's revision only when the rows differ
        // (`__brycomp_pybridge.walk`), and which a keyed block's walk tells of a
        // change under any row it holds (`watch`), its key maybe moved. A
        // derived alone would not do: Svelte runs a
        // block again, unasked, whenever an effect writes something it reaches
        // through deriveds, and a thousand selects written as they mount ran it
        // a thousand times. Written here, in runes, since the runtime knows no
        // host; a server, which has no effect, takes the rows as the block
        // reads them.
        `const ${CALLS.collection} = (compute, keyOf) => {`,
        `    const walk = __brycomp_pybridge.walk(keyOf);`,
        `    const yielded = $derived.by(() => ({ rows: walk.computed(compute) }));`,
        `    let revision = $state.raw(0);`,
        `    let count = 0;`,
        `    $effect.pre(() => { walk.watch(); if (walk.refresh(yielded.rows)) revision = ++count; });`,
        `    const rows = () => (revision, walk.held === undefined && walk.refresh(yielded.rows), walk.held);`,
        `    rows.noted = walk.noted;`,
        `    return rows;`,
        `};`,
        // What `(name := value)` in a handler compiles to, and `name := value`
        // standing alone in a function of the script (`assignName`).
        `const ${CALLS.assign} = (name, value) => __brycomp_assignName(${NS}, name, value);`
        // The same walrus aimed at an attribute or a key rather than a name,
        // and `bind:group`'s action, are imported under the names the markup
        // pass emits (`__brycomp_setattr`, `__brycomp_setitem`, `__brycomp_group`) rather than
        // assigned here from a bare one an author could have declared.
    ];
}

// One signal per module-level name, published to Brython as an accessor.
// Everything the compiler adds is bound after this, in `injectedBindings`;
// bound before, an injection would silently take a name the author declared.
//
// The namespace must NOT be a $state proxy: Svelte would deep-proxy every
// Python value stored in it, and a proxied Brython object fails its own type
// checks (`repr((1, 2))` raises "descriptor '__repr__' requires a 'tuple'
// object but received a 'tuple'"). $state.raw keeps values opaque, so the cell
// follows *rebinding a name*, and a revision signal beside it follows a
// mutation in place: `__brycomp_track` marks the container, and `items.append(x)` bumps
// the revision every reader also reads, the object keeping its identity.
//
// The names `class` binds that no other binding of the module takes.
const declaredClasses = (c) => {
    const taken = new Set([...c.bindables, ...c.state, ...[...c.funcs, ...c.deriveds, ...c.effects, ...c.inspects].map((one) => one.name)]);

    return c.classes.filter((name) => !taken.has(name));
};

// Whether a prop's write is the one init() makes on its annotation's own line,
// the default it declares (`annotatedAt`), asked of the line the module runs.
// The first write there, and only it: `text: str = " d "; text = text.strip()`
// writes the prop twice on that line, the second time as the child.
const declaring = (c, n) =>
    c.annotatedAt?.[n] === undefined
        ? 'false'
        : `__brycomp_undeclared.has('${n}') && __brycomp_pybridge.declaring(this, ${c.annotatedAt[n]}) && __brycomp_undeclared.delete('${n}')`;

// The props whose default init() has yet to write, emptied when it returns.
const undeclared = (c) =>
    `const __brycomp_undeclared = new __brycomp_global.Set(${JSON.stringify(c.bindables.filter((n) => c.annotatedAt?.[n] !== undefined))});`;

function authorBindings(c) {
    return [
        // The namespace inherits its bindings' accessors and nothing else: a
        // name the program never bound, `constructor` or `toString`, is
        // unbound, where `Object.prototype` answered it with a function.
        `const __brycomp_proto = __brycomp_global.Object.create(null);`,
        // The names a `from m import *` binds get their accessors at run time,
        // in a component unsubscribed with its own list; a store keeps its
        // subscriptions for as long as the page, and notes each under `names`,
        // which it publishes when it has no `__all__` (`starredMembers`).
        ...(c.starred
            ? [`__brycomp_global.Object.defineProperty(__brycomp_proto, '$bryntimeStarred', { value: { owner: ${c.store ? 'undefined, names: new __brycomp_global.Set()' : SUBS} } });`]
            : []),
        // What Python writes goes up as JavaScript's own, a scalar its number
        // and a container its view, its original kept beside it (`handOver`),
        // which `unproxied` gives Python again while the prop still holds what
        // the write handed over; a parent's setter may decide otherwise.
        //
        // What init() writes to a prop that declares a default is that
        // default, Svelte's fallback, the last write winning as for any prop.
        // One that declares none has no fallback, so init() writes it to the
        // prop while the parent passes nothing. And so does a server, where
        // Svelte reads a fallback as the props are destructured, before init()
        // has written it.
        //
        // Two Python values may cross as one number, `15` and `15.0`, where
        // Svelte sees no change: what Python reads is then what moves the
        // revision its readers read. And one value read as two objects, the
        // float a JavaScript number reads as and the float written over it,
        // moves nothing (`changesNothing`).
        //
        // A plain prop (`plainProps`) is Svelte's own. One the module never
        // writes (`written`) has no setter: Svelte reads it again at each read,
        // and so does Python, which notes such a read as one no signal follows
        // unless a Python parent's getter answered (`readProp`); its default,
        // which a server destructures before init() wrote it, read off its box
        // while the parent passes nothing. A write the analysis did not see is
        // refused, with the prop and the file (`readOnlyProp`): with no setter
        // it would have gone nowhere.
        //
        // One the module writes has the setter whose assignment Svelte holds
        // the prop for, in a derived of the parent's getter, and the write
        // lands there unread, as Svelte compares it: the object the prop holds
        // handed back when the write is that value (`changesNothing`), as
        // Python last read or wrote it (`seenOf`), since a Python parent hands
        // its own float, never `===` to the child's number. Read first, the
        // write took the parent's next value in and hid it under the child's.
        // And a write Svelte refuses, made while the page renders, leaves the
        // prop following what it held, as Brycomp's accessor leaves a state.
        //
        // A route's `data` is SvelteKit's merge of its nodes' plain objects,
        // read back as the dict of what the `load()`s returned (`routeData`),
        // a state SvelteKit replaces at each navigation, which a signal follows.
        ...c.bindables.map((b) => {
            const declared = c.defaulted.includes(b);
            const box = bindableDefault(b);
            const bound = bindableVariable(b);
            const plainProp = c.plainProps.includes(b);
            const routed = b === 'data' && routeComponent(c.source);
            const readOnly = plainProp && !c.written.has(b);
            const seen = seenOf(b);
            const read = readOnly ? (routed ? bound : `__brycomp_pybridge.readProp(() => ${bound})`) : plainProp ? `(${seen} = ${bound})` : bound;
            const given = readsPassed(c, b) ? passed(b) : 'undefined';
            const parentNow = readsPassed(c, b) ? `, () => __brycomp_untrack(() => ${passed(b)})` : '';
            const held = !declared
                ? `__brycomp_unproxied(${read}, ${crossed(b)}, ${given})`
                : readOnly
                  ? `((__brycomp_read) => (__brycomp_read === undefined ? ${box}.py : __brycomp_unproxied(__brycomp_read, ${crossed(b)}, ${given}, ${box})))(${read})`
                  : `__brycomp_unproxied(${read}, ${crossed(b)}, ${given}, ${box})`;
            const written = `const __brycomp_written = __brycomp_track(${NEXT_VALUE}, ${bump(b)}${c.store ? '' : `, ${SUBS}`});`;
            const handed = plainProp
                ? `${crossed(b)} = __brycomp_handOver(__brycomp_written, (__brycomp_crossing) => { ${bound} = ${seen} = __brycomp_changesNothing(__brycomp_written, ${seen}) ? ${seen} : __brycomp_crossing; }${parentNow});` +
                  ` if (!__brycomp_changesNothing(__brycomp_written, ${bump(b)}.last)) { ${bump(b)}.last = __brycomp_written; ${bump(b)}(); }`
                : `const __brycomp_was = __brycomp_untrack(() => ${held});` +
                  ` ${crossed(b)} = __brycomp_handOver(__brycomp_written, (__brycomp_crossing) => { ${bound} = __brycomp_crossing; }${parentNow});` +
                  ` if (!__brycomp_changesNothing(__brycomp_pyBind(__brycomp_untrack(() => ${held})), __brycomp_pyBind(__brycomp_was))) ${bump(b)}();`;
            const assigned = declared
                ? `${written} if (${declaring(c, b)}) { ${box}.py = __brycomp_written;` +
                  ` __brycomp_handOver(__brycomp_written, (__brycomp_crossing) => { ${box}.value = __brycomp_crossing; });` +
                  ` if (${bound} !== undefined) return; } ${handed}`
                : `if (!(${declaring(c, b)}) || ${bound} === undefined) { ${written} ${handed} }`;
            const refused = `${RUNTIME.readOnlyProp}('${b}', ${JSON.stringify(c.source)});`;
            const set = readOnly
                ? declared
                    ? `if (${declaring(c, b)}) { ${written} ${box}.py = __brycomp_written;` +
                      ` __brycomp_handOver(__brycomp_written, (__brycomp_crossing) => { ${box}.value = __brycomp_crossing; }); ${bump(b)}(); return; } ${refused}`
                    : `if (${declaring(c, b)}) return; ${refused}`
                : plainProp
                  ? `const __brycomp_held = ${bump(b)}.held; try { ${assigned} } catch (__brycomp_refused) { __brycomp_track(__brycomp_held, ${bump(b)}, ${SUBS}); throw __brycomp_refused; }`
                  : assigned;
            const value = plainProp ? `(${bump(b)}.last = __brycomp_pybridge.prop(${routed ? RUNTIME.routeData : '__brycomp_pyBind'}(${held})))` : `__brycomp_pyBind(${held})`;

            return (
                `__brycomp_bind(__brycomp_proto, '${b}', () => (__brycomp_SHAPING.on ? __brycomp_followOwn(${value}) : (${rev(b)}, __brycomp_follow(${value}))),` +
                ` function (${NEXT_VALUE}) { ${set} }, () => ${plainProp && !readOnly ? `(${seen} = ${bound})` : bound});`
            );
        }),
        // Brycomp's accessor (`stateBinding`): the rows of an `{#each}` follow
        // the value's own changes and what they read under it
        // (`__brycomp_pybridge.walk`). A store's name keeps JavaScript's array as it
        // was handed until Python reads it (`storeTrack`, `storeHeld`).
        ...c.state.map((n) => stateBinding(HOST, n, n, c.store ? { track: RUNTIME.storeTrack, read: RUNTIME.storeHeld } : { subs: SUBS })),
        // A name bound by `class` is declared, no state: no revision, no watch.
        // Its accessor follows, in a reaction, the special methods its
        // metaclass gives it when the metaclass is the author's
        // (`__brycomp_pybridge.declared`), which an operation on the class looks up and
        // no read names; any other class is written as the namespace's own
        // property as its statement runs (`__brycomp_pybridge.declare`), and read as
        // any name is. A name another binding gives an accessor keeps that one.
        ...declaredClasses(c).flatMap((n, at) => [
            ...(at === 0 ? ['const __brycomp_classes = __brycomp_global.Object.create(null);'] : []),
            `__brycomp_bind(__brycomp_proto, '${n}', () => __brycomp_pybridge.declared(__brycomp_classes[${JSON.stringify(n)}]), function (${NEXT_VALUE}) { __brycomp_pybridge.declare(this, '${n}', ${NEXT_VALUE}, __brycomp_classes); });`
        ]),
        ...c.funcs.map((f) => stateBinding(HOST, f.name, fn(f.name), { subs: c.store ? null : SUBS, held: stateRead(f.name, fn(f.name)) })),
        ...c.inspects.map(
            (i) => `__brycomp_bind(__brycomp_proto, '${i.name}', () => ${cellRead(i.name)}, (${NEXT_VALUE}) => { ${cellWrite(i.name, NEXT_VALUE)}; });`
        ),
        // A root's name reads as its destructor, once its `def` has run and
        // before the root is made (`laterRoot`); the setter takes the function
        // its declaration writes, which is what Brython writes when the `def`
        // runs, and any other write is the name's (`effectWrite`).
        ...c.effects.map((e) =>
            e.root
                ? `__brycomp_bind(__brycomp_proto, '${e.name}', () => (${namedRead(e.name)} !== undefined ? ${namedRead(e.name)}.value : ` +
                  `${cellRead(e.name)} === undefined ? undefined : ${destroyer(e.name)}.stop), ` +
                  `function (${NEXT_VALUE}) { ${effectWrite(e)} }, () => ${effectName(e.name)});`
                : `__brycomp_bind(__brycomp_proto, '${e.name}', () => ${effectName(e.name)}, function (${NEXT_VALUE}) { ${effectWrite(e)} });`
        ),
        // __brycomp_follow(): a @derived that hands back a container it was given is the one
        // place the revision cannot travel by itself: Svelte memoises the
        // derived on `===`, so the reader subscribes to the object instead.
        // Read through its cell until its declaration binds the body
        // (`installed`): what a `:=` wrote before.
        ...c.deriveds.map(
            (d) =>
                `__brycomp_bind(__brycomp_proto, '${d.name}', () => ${RUNTIME.pyRead}(() => (${installed(d.name)} ? __brycomp_follow(${d.name}) : __brycomp_invoke(${cellRead(d.name)}))), ` +
                `function (${NEXT_VALUE}) { ${derivedWrite(d)} }, () => ${cellRead(d.name)}, true, true);`
        )
    ];
}

// A module's is replaced by a new one when its body raises (`moduleLoad`).
//
// And how an error's Python line becomes a line of this file (Bryntime's
// `placeLines`), and where the template's own code begins in the module's
// source, so that a read made there is the template's however deep it is
// written, with the names no statement binds, which are no absence there.
// Only a component has template functions to place. Registered under the
// namespace, which a frame of this code holds as its globals, whoever called
// the function, a callback a library keeps or a handler another component set:
// two variants of one file, which a plugin may shift by lines, are two
// namespaces under one name. And under the file, for a frame of no namespace
// registered.
function componentNamespace(c) {
    return [
        ``,
        ...namespaceObject(HOST, { name: c.namespace, replaced: c.store }),
        ...(c.store ? [] : [`__brycomp_placeLines(${JSON.stringify(c.source)}, ${JSON.stringify(c.lines)}, ${NS});`]),
        ...(c.templateLine === undefined
            ? []
            : [`__brycomp_templateFrom(${JSON.stringify(c.source)}, ${c.templateLine}, ${JSON.stringify(c.unwritten)}, ${NS});`])
    ];
}


// Everything the compiler adds: the injected helpers, the template bridge's
// entries, the JavaScript names and the Python modules a directive names. All
// of it after `authorBindings`, so a name the author declared always wins.
function injectedBindings(c) {
    return [
        ...injectedPreamble(c, true),
        ...injections(c, true),
        ...markerBindings(c),

        // The adapters compiled template expressions call (`ADAPTERS`).
        ...(c.store ? [] : Object.entries(ADAPTERS).map(([name, answer]) => `__brycomp_bind(__brycomp_proto, '${name}', () => ${answer});`)),
        // The second argument is what the component imported in its
        // `<script module>`, published so Python can read it.
        ...jsNameBindings(HOST, c, c.jsNames)
    ];
}

// Running the module body, which is what fills every cell the sections above
// declared. Nothing that reads a Python name may come before it.
// A store's name as JavaScript reads it, from `value`, the expression that reads
// what it holds now.
const storeRead = (value) => `${RUNTIME.storeMember}(${value})`;
// And what its setter keeps of `value`, what JavaScript assigned.
const storeWrite = (value) => `${RUNTIME.storeValue}(${value})`;


// And the names those star imports brought, on a store with no `__all__`: it
// publishes every name it has, and these the source does not spell. Each the
// way a name the compiler gave no signal is published, read and written
// through the namespace.
const starredMembers = (c) =>
    c.store && c.starred && !c.listsAll
        ? [
              `for (const __brycomp_name of ${NS}.$bryntimeStarred.names) {` +
                  ` if (__brycomp_global.Object.hasOwn(${STORE_FACADE}, __brycomp_name)) continue;` +
                  ` __brycomp_global.Object.defineProperty(${STORE_FACADE}, __brycomp_name, { enumerable: true,` +
                  ` get: () => ${storeRead(`${NS}[__brycomp_name]`)},` +
                  ` set: (${NEXT_VALUE}) => { ${NS}[__brycomp_name] = ${storeWrite(NEXT_VALUE)}; } }); }`
          ]
        : [];

function initCall(c) {
    // A module's body runs when it is imported (`moduleLoad`).
    if (c.store) return [];

    return [
        ``,
        `__brycomp_init(${NS});`,
        ...unboundRefusals(HOST, c.unbound, c.listedAt),
        ...(c.bindables.length ? [`__brycomp_undeclared.clear();`] : []),
        ``
    ];
}

// Whether a component hands a parent an instance API (`@export`).
const exportsApi = (c) => !c.store && c.funcs.some((f) => f.exported);

function instanceExports(c) {
    return [
        // Event handlers are called with a DOM event Python never asked for.
        // Truncating to the declared arity is a placeholder for a real interop
        // policy (jsobj2pyobj on demand), enough to make handlers work.
        // An uncaught Python exception arrives in JS without message or stack;
        // pyError fills them in, naming the function and the file it came from.
        // `pyComponent`, and not a wrapper written out here: a rule added to the
        // runtime's own reaches this boundary too.
        // A **reader** for the component's own functions, and the written-out
        // call for a template expression. The two wrappers differ in what they
        // are given because they differ in what the name means: an author's
        // `def` may sit under a decorator, so its value has to be read at the
        // call, and an `__brycomp_expr_N` is this compiler's own and never moves.
        //
        // What a template reads: a store has none, and hands its functions on
        // through the namespace (`__brycomp_store`, `__brycomp_export_*`), so a wrapper of its
        // was made and never read.
        ...(c.store ? [] : c.funcs).map((f) =>
            componentWrapper(f) === RUNTIME.pyExpression
                ? `const ${wrapperName(f.name)} = ${RUNTIME.pyExpression}((a) => ${stateRead(f.name, fn(f.name))}(...a), ` +
                  `${JSON.stringify(`${f.name}() — ${c.source}`)}, ${f.arity === Infinity ? '1 / 0' : f.arity}, ` +
                  `${KEPT_PYTHON.test(f.name) ? 'true' : HANDED.test(f.name) ? `'child'` : COMPARED.test(f.name) ? `'${f.name.match(COMPARED)[1]}'` : 'false'}` +
                  `${WRITES.test(f.name) ? ', true' : ''});`
                : `const ${wrapperName(f.name)} = ${RUNTIME.pyComponent}(() => ${stateRead(f.name, fn(f.name))}, ` +
                  `${JSON.stringify(`${f.name}() — ${c.source}`)}${f.exported && !c.store ? ', true' : ''});`
        ),
        // Whether each template expression that calls nothing has read
        // JavaScript's own data, which nothing follows, and is read afresh at
        // each render (`__brycomp_pybridge.reading`, the markup's `unmemoized`): one
        // flag per expression, held from the start, one shape for the object
        // its reads look up at every render.
        ...(c.rereads.length > 0 ? [`const __brycomp_expr_reread = { ${c.rereads.map((m) => `${m}: false`).join(', ')} };`] : []),
        // What a parent holding `bind:this` can call. Svelte gathers whatever an
        // instance script exports into `$$exports` and hands that object back,
        // so a specifier list is enough: `export { focus }` becomes
        // `var $$exports = { focus }`.
        //
        // Each under a variable of its own the name's every binding writes
        // (`liveExport`), with the function it holds (`exportedMember`): a
        // `$state.raw`, which Svelte hands back through a getter, so the parent
        // reads what the name holds now, keeps what it read, and its page
        // follows the name, as it follows an export of a Svelte child's state. A
        // plain `let` answered a call and left the page on what it showed. The
        // name's own wrapper called whatever the name held at the call.
        //
        // Written untracked: a bytearray the export watches is taken again when
        // Python hands JavaScript the hand, a template's call of a Python
        // function among them, inside a derived, where Svelte refuses a write.
        //
        // A component with no `@export` exports nothing, which is theirs too: an
        // instance exposes only what it says it exposes.
        ...(exportsApi(c)
            ? [
                  ``,
                  ...c.funcs
                      .filter((f) => f.exported)
                      .flatMap((f) => [
                          `let ${api(f.name)} = $state.raw();`,
                          `${RUNTIME.liveExport}(${NS}, ${JSON.stringify(f.name)}, (__brycomp_value) => { const __brycomp_member = ` +
                              `${RUNTIME.exportedMember}(__brycomp_value); __brycomp_untrack(() => { ${api(f.name)} = __brycomp_member; }); });`
                      ]),
                  `export { ${c.funcs
                      .filter((f) => f.exported)
                      .map((f) => `${api(f.name)} as ${f.name}`)
                      .join(', ')} };`
              ]
            : []),
        ...(c.store
            ? [
                  ``,
                  // Module-scope signals live once for the whole app. Exported
                  // through getters because Svelte forbids exporting a reassigned
                  // $state binding directly, and a getter is what keeps the read
                  // reactive at the call site.
                  // `__all__` says what a module exports, here as in a `.py`:
                  // `c.published` lets every name through when the module wrote
                  // no `__all__`, and only the listed ones when it did.
                  //
                  // What a getter hands JavaScript is a crossing too, the other
                  // way, decided by the value the name holds when it is read and
                  // not by what bound the name: `__brycomp_storeMember` makes a float a
                  // number, keeps a container itself, and hands a Python
                  // callable over as a call of that callable, a `def` too.
                  //
                  // Under a name of the compiler's, and exported as `store`:
                  // `store` may be a name of the module's own, whose cell or
                  // derived is declared under it in this same scope.
                  //
                  // Read through the namespace, as Python reads the name: its
                  // accessor is the one door that knows a name `del` removed, a
                  // cell a cleanup is handed as born, and the rows of a loop.
                  // Read off its cell, a deleted derived ran a body it no longer
                  // had, and a state read `undefined` in an early cleanup. A
                  // state's read as JavaScript's (`storeShown`), which takes a
                  // value handed as it is, where Python's makes it its own.
                  // Its keys those the module holds now (`storeFacade`).
                  `const ${STORE_FACADE} = ${RUNTIME.storeFacade}({`,
                  ...c.state.filter(c.published).map((n) => `    get ${n}() { return ${RUNTIME.storeShown}(${NS}, '${n}'); },`),
                  ...c.unsignalled.map((n) => `    get ${n}() { return ${storeRead(`${NS}.${n}`)}; },`),
                  // The parameter and the name its body reads are one constant.
                  // `__brycomp_pyArg`, because this setter is a **crossing**:
                  // `store.amount = 0.25` puts a Python float where Python
                  // expects one, as `store.set_amount(0.25)` does. The table of
                  // crossings in bridge.js lists this door and its getter.
                  //
                  // The same conversion the call boundary owes, and no more: a
                  // scalar becomes its Python self and an object keeps its
                  // identity, here as it does for `store.take(rows)`.
                  //
                  // Written through the namespace, as a Python assignment is:
                  // its accessor is the one door that tracks the value and puts
                  // back a name `del` removed, and that keeps an array as it
                  // was handed until Python reads it (`storeTrack`), whichever
                  // door wrote it.
                  ...c.state
                      .filter(c.published)
                      .map((n) => `    set ${n}(${NEXT_VALUE}) { ${NS}.${n} = ${storeWrite(NEXT_VALUE)}; },`),
                  ...c.unsignalled.map((n) => `    set ${n}(${NEXT_VALUE}) { ${NS}.${n} = ${storeWrite(NEXT_VALUE)}; },`),
                  ...c.deriveds
                      .filter((d) => c.published(d.name))
                      .map((d) => `    get ${d.name}() { return ${storeRead(`${NS}.${d.name}`)}; },`),
                  ...c.funcs
                      .filter((f) => c.published(f.name))
                      .map((f) => `    get ${f.name}() { return ${storeRead(`${NS}.${f.name}`)}; },`),
                  `}, ${NS});`,
                  `export { ${STORE_FACADE} as store };`,
                  // Its default export too, made by the module JavaScript
                  // imports (`svelthon.js`, `eagerModule`).
                  //
                  // Named exports too: a `.py` is not only a store. SvelteKit
                  // looks for `load`, `actions`, `GET`, by name, on the module.
                  // Live, as a `.py` publishes its own: the value the name holds
                  // now, a `def` a decorator turned into data published as data,
                  // a number written over a `def` as that number, and nothing
                  // after `del`, as the getter above reads it. Through the
                  // namespace: the cell itself read at the top of the module is
                  // what Svelte reports as `state_referenced_locally`.
                  ...(storeExports(c).length
                      ? [
                            ``,
                            ...storeExports(c).map((f) => `let __brycomp_export_${f.name};`),
                            `export { ${storeExports(c)
                                .map((f) => `__brycomp_export_${f.name} as ${f.name}`)
                                .join(', ')} };`
                        ]
                      : [])
              ]
            : [])
    ];
}

// Last, because an effect runs its body the moment it is created: anything it
// reads has to exist, and that means every wrapper above it. A module's run
// with its body, when it is imported (`moduleLoad`).
function effectBlocks(c) {
    return c.store ? [] : effectLines(c);
}

function effectLines(c) {
    return [
        // Deliberately *not* untracked: discovering what the body read is the
        // whole point. A Python function that returns a callable hands back a
        // teardown, exactly as a Svelte effect does.
        // `$inspect` is given the call, not its result: Svelte wraps whatever it
        // receives in a thunk of its own and re-reads it on every change, so the
        // lambda is re-run and the namespace accessors do the tracking. A
        // production build drops the whole line, theirs and not ours.
        // The lambda is called *inside* the rune both times, never hoisted into a
        // const first: hoisting reads the values once, outside the tracking
        // context, and the logger then fires on `init` and never again.
        //
        // The `.with(…)` argument is the exception to that: Svelte moves it as it
        // is written, into `(...args) => inspector(...args)` in a browser, read at
        // each log, and into `inspector('init', ...values)` on a server, read
        // before the values. So the logger is written as the expression it is,
        // and in a function called there and then: reading the cell outside one
        // is what `state_referenced_locally` reports, twice per `inspect_with`,
        // on every build, about a name the author cannot have. Inside a function
        // that takes the arguments, the server read the values first, and a
        // logger's factory saw what was not yet there.
        ...c.inspects.map((i) =>
            i.logger
                ? `$inspect(...__brycomp_invoke(__brycomp_invoke(${fn(i.name)})[0])).with((() => ${CALLS.event}(__brycomp_invoke(__brycomp_invoke(${fn(i.name)})[1])))());`
                : `$inspect(...__brycomp_invoke(${fn(i.name)}));`
        ),
        // A root owns its own scope: it is not cleaned up when the component is,
        // which is the point: the destructor is handed to Python under the
        // decorated name, and calling it is what ends the effect.
        ...c.effects.flatMap((e) => [
            ``,
            // `root` is a scope and `pre` is a moment, so they compose rather
            // than exclude each other, which is what stacking the two
            // decorators says, and what the nesting emits.
            e.root
                ? `${destroyer(e.name)}.start(() => $effect.root(() => { $effect${e.pre ? '.pre' : ''}(() => {`
                : `$effect${e.pre ? '.pre' : ''}(() => {`,
            `    let teardown;`,
            `    try { teardown = __brycomp_invoke(${fn(e.name)}); }` +
                ` catch (err) { throw ${RUNTIME.pyError}(err,${JSON.stringify(`${e.name}() — ${c.source}`)}); }`,
            // What an effect hands back is a *Python* value, so the question is
            // whether Python can call it, not whether JavaScript can. A bound
            // method, `resource.close`, the plainest teardown there is, is a
            // Brython object that `typeof` calls `object`, and so is a callable
            // instance. `pyTeardown` answers the wide question and hands back
            // something JavaScript can call, receiver included, or nothing. An
            // `async def` hands back a coroutine, which it starts instead.
            `    const __brycomp_cleanup = ${RUNTIME.pyTeardown}(teardown, ${JSON.stringify(`${e.name}() — ${c.source}`)});`,
            `    if (__brycomp_cleanup) return () => { __brycomp_cleanup(); };`,
            e.root ? (holders(c) ? `}); __brycomp_holders += 1; return __brycomp_release; }));` : `}); }));`) : `});`
        ]),
        // untrack, because a hook reads the component's names through the
        // namespace accessors, and those reads are signal reads. `mounts += 1`
        // inside on_mount would otherwise make the effect depend on state it
        // also writes, and Svelte loops until it gives up with
        // effect_update_depth_exceeded.
        //
        // A hook is the value its name holds once the script has run, not the
        // `def` the compiler saw: a `def` under an `if` not taken leaves the
        // name unbound, which here is `undefined`, as `del` leaves it, and a
        // hook nobody bound is not called, as Svelte's `onMount` in a branch
        // not taken is never registered. Any other value is called and reports
        // its own error. Held in the wrapper a hook goes through, which starts
        // an `async def` and places an error.
        //
        // What `on_mount` hands back is its cleanup, as with Svelte's
        // `onMount`, and it runs before `on_destroy`: Svelte tears a
        // component's effects down in the order they were made.
        //
        // Captured as the component is made, which is when Svelte's `onMount`
        // registers the callback it is handed, and called once it is mounted.
        // Read from inside the effect, it was the hook the name held at the
        // first flush: a hook rebound or removed between `mount()` and the
        // flush ran the other, or none, and one added ran where none was
        // registered.
        ...(c.lifecycle('on_mount')
            ? [
                  ``,
                  `const __brycomp_mounted = __brycomp_untrack(() => ${c.hook('on_mount')});`,
                  `$effect(() => {`,
                  `    const __brycomp_unmounted = __brycomp_mounted === undefined ? undefined :` +
                      ` ${RUNTIME.pyTeardown}(__brycomp_untrack(() => ${RUNTIME.pyHook}(() => __brycomp_mounted, ${JSON.stringify(`on_mount() — ${c.source}`)})()),` +
                      ` ${JSON.stringify(`on_mount() — ${c.source}`)});`,
                  `    if (__brycomp_unmounted) return () => { __brycomp_unmounted(); };`,
                  `});`
              ]
            : []),
        // Through Svelte's `onDestroy`, which the server's renderer calls when
        // a render closes, as the client calls it when the component goes.
        // Captured while the component is alive: read from a teardown, once
        // destroyed, the name yields no function at all.
        ...(c.lifecycle('on_destroy')
            ? [
                  ``,
                  `const __brycomp_teardown = __brycomp_untrack(() => { const held = ${c.hook('on_destroy')};` +
                      ` return held === undefined ? undefined : ${RUNTIME.pyHook}(() => held, ${JSON.stringify(`on_destroy() — ${c.source}`)}); });`,
                  `if (__brycomp_teardown !== undefined) __brycomp_onDestroy(__brycomp_teardown);`
              ]
            : [])
    ];
}

// The plain module: a `.py` compiled to ordinary JavaScript. No runes, so no
// need for the Svelte compiler and no need to be renamed `.svelte.js`, which is
// what lets SvelteKit find a `+page.server.py` in its manifest. It is the mirror
// of a plain `.ts` next to a `.svelte.ts`.
//
// The same five moments as a component, minus everything a template needs.

function plainPreamble(c) {
    return [
        `import { init as __brycomp_init } from ${JSON.stringify(c.body)};`,
        `import { ${runtimeAliases(HOST, [
            'bind', '__brycomp_pybridge', 'jsGlobal', 'pyCall', 'pyError', 'plainData', 'pyArg',
            'pyData', 'pyExport', 'routeLoad', 'routeServerLoad', 'jsServerLoad', 'routeActions', 'jsCall', 'pyBind', 'NONE', 'helpers',
            'pythonModule', 'group', 'invoke', 'liveExport', 'readOnlyImport'
        ])} } from 'svelthon/bridge';`,
        ...c.jsImports.map((one) => jsImportLine(HOST, one)),
        ``
    ];
}

function plainDeclarations(c) {
    return [
        ...c.state.map((n) => `let ${held(n)};`),
        ...[...c.funcs, ...c.plainDeriveds].map((f) => `let ${fn(f.name)};`),
        ``
    ];
}

function plainBindings(c) {
    return [
        // No markup here, so none of what a template expression calls (`__brycomp_event`,
        // `__brycomp_assign`, `__brycomp_group`, `__brycomp_truthy` and the rest) is emitted. Nothing
        // of `Object.prototype` is a name, as in `authorBindings`.
        `const __brycomp_proto = __brycomp_global.Object.create(null);`,
        ...c.state.map((n) => `__brycomp_bind(__brycomp_proto, '${n}', () => ${held(n)}, (${NEXT_VALUE}) => { ${held(n)} = ${NEXT_VALUE}; });`),
        ...c.funcs.map(
            (f) =>
                `__brycomp_bind(__brycomp_proto, '${f.name}', () => ${fn(f.name)}, (${NEXT_VALUE}) => { ${fn(f.name)} = ${NEXT_VALUE}; }, () => ${fn(f.name)});`
        ),
        ...c.plainDeriveds.map(
            (d) =>
                `__brycomp_bind(__brycomp_proto, '${d.name}', () => __brycomp_invoke(${fn(d.name)}), function (${NEXT_VALUE}) { ${derivedWrite(d, true)} }, () => ${fn(d.name)}, true, true);`
        ),
        // A class is bound as in a component (`authorBindings`), so the
        // namespace sees its statement add the name, as `globals()` does.
        ...declaredClasses(c).flatMap((n, at) => [
            ...(at === 0 ? ['const __brycomp_classes = __brycomp_global.Object.create(null);'] : []),
            `__brycomp_bind(__brycomp_proto, '${n}', () => __brycomp_pybridge.declared(__brycomp_classes[${JSON.stringify(n)}]), function (${NEXT_VALUE}) { __brycomp_pybridge.declare(this, '${n}', ${NEXT_VALUE}, __brycomp_classes); });`
        ]),
        ...injections(c, false),
        ...markerBindings(c),

        // A module has no `<script module>`, so nothing joins its own imports.
        ...jsNameBindings(HOST, c),
        ``
    ];
}

// Replaced by a new one when its body raises (`moduleLoad`).
function plainInit(c) {
    return [...namespaceObject(HOST, { name: pythonModuleName(c.source), replaced: true }), ``];
}

// The functions a reactive module also exports by name. A function it names
// `store` is not one: that name is the module's `store` object, which reaches
// the function as `store.store`, and Python's importers as `module.store`.
const storeExports = (c) => c.funcs.filter((f) => c.published(f.name) && f.name !== 'store');

// What a module exports by name, filled as its body binds it: a `.py` hands
// JavaScript every name through the boundary, a `.svelte.py` its functions,
// the rest through `store`. The `load` SvelteKit reads off a route answers it
// a plain object (`routeLoad`), a server module's what crosses to the browser
// (`routeServerLoad`), and its `actions` answer what they return pickled as
// they return it (`routeActions`).
const ROUTE_LOAD = { ...HOST, runtime: { ...RUNTIME, pyExport: RUNTIME.routeLoad } };
const ROUTE_SERVER_LOAD = { ...HOST, runtime: { ...RUNTIME, pyExport: RUNTIME.routeServerLoad } };
const ROUTE_ACTIONS = { ...HOST, runtime: { ...RUNTIME, pyExport: RUNTIME.routeActions } };

const liveExports = (c) =>
    c.store
        ? storeExports(c)
              .map(
                  (f) =>
                      `__brycomp_liveExport(${NS}, ${JSON.stringify(f.name)}, (__brycomp_value) => { __brycomp_export_${f.name} = ` +
                      `${storeRead('__brycomp_value')}; });`
              )
        : [
              ...liveExportLines(HOST, { ...c, exported: c.exported.filter((n) => !(c.loaded && n === 'load') && !(c.acted && n === 'actions')) }),
              ...liveExportLines(c.serverRoute ? ROUTE_SERVER_LOAD : ROUTE_LOAD, { ...c, exported: c.exported.filter((n) => c.loaded && n === 'load') }),
              ...liveExportLines(ROUTE_ACTIONS, { ...c, exported: c.exported.filter((n) => c.acted && n === 'actions') })
          ];

// The function that runs a module's body (Brycomp's `moduleLoad`): the body, the
// refusals that read what it bound, the exports it filled, and a store's
// effects. A `.remote.py` is eager, loaded by SvelteKit when it decides, as a
// route module is, and refused by it when it exports a default, and reached by
// JavaScript through the module that calls it (`svelthon.js`,
// `eagerModule`). A failed attempt's effect roots are that attempt's, so the
// next one makes its own.
function storeOrModuleLoad(c) {
    if (!c.store && !c.plain) return [];

    const name = pythonModuleName(c.source);

    return moduleLoad(HOST, {
        name,
        eager: c.eager,
        run: [
            // A module SvelteKit keeps out of the browser says so first: what it
            // defines cannot cross there by its name (`serverModule`).
            ...(serverOnly(c.source) ? [`__brycomp_pybridge.serverModule(${JSON.stringify(name)});`] : []),
            `__brycomp_init(${NS});`,
            ...unboundRefusals(HOST, c.unbound, c.listedAt),
            ...starredMembers(c),
            ...liveExports(c),
            ...(c.store ? effectLines(c) : [])
        ],
        renewed: c.effects.filter((e) => e.root).map((e) => `${destroyer(e.name)} = ${RUNTIME.laterRoot}();`)
    });
}

// A component SvelteKit renders for a route, which it hands its merged `data`:
// a page, a layout, an error page, a layout reset among them (`+page@.svelte`).
const routeComponent = (source) => /(^|[/\\])\+(page|layout|error)(@[^/\\]*)?\.svelte$/.test(source);

// SvelteKit's own rule for a module the browser must never import (its
// `guard` plugin): a file named `server.*` or `*.server.*`, or one in a
// `server/` directory outside the routes. The path is the project's.
const serverOnly = (source) => {
    const path = '/' + source.replaceAll('\\', '/');

    return /[/.]server\.[^/]+$/.test(path) || (/\/server\//.test(path) && !path.startsWith('/src/routes/'));
};

// SvelteKit reads a route module's names off it, and refuses a default export
// there: a `.py` exports by name only (Brycomp's `moduleExports`), filled by the
// body as it binds them (`liveExports`, `moduleLoad`). A server route's `load`
// that `__js__` brings is JavaScript's, relayed as a JavaScript server
// module's is (`jsServerLoad`).
const plainExports = (c) =>
    c.serverRoute && c.exported.includes('load') && c.jsImported.includes('load')
        ? [
              ...moduleExports(HOST, { ...c, exported: c.exported.filter((n) => n !== 'load') }),
              `const __brycomp_svelthon_load = ${RUNTIME.jsServerLoad}(() => ${jsLocal(HOST, 'load')});`,
              'export { __brycomp_svelthon_load as load };'
          ]
        : moduleExports(HOST, c);

// The order, which is the one thing about this file that cannot be read off any
// single section. Four constraints hold it, and `tests/sections.test.js` asserts
// all four on the emitted script rather than on this list, since a list can only
// restate itself:
//
//   1. the injections bind *after* the author's names, or they take them;
//   2. init() comes after every binding, since it is what fills them;
//   3. the exported wrappers come after init(), so they call something;
//   4. the effects come last, since an effect runs its body on creation.
//
// A module keeps the same order inside the function that runs its body when it
// is imported (`moduleLoad`), last, so that it finds every declaration.
//
// Nothing breaks if a section moves. Something subtle stops working.
const COMPONENT_SECTIONS = [
    preamble,
    declarations,
    templateBridge,
    authorBindings,
    componentNamespace,
    injectedBindings,
    initCall,
    instanceExports,
    effectBlocks,
    storeOrModuleLoad
];

const PLAIN_SECTIONS = [
    plainPreamble,
    plainDeclarations,
    plainBindings,
    plainInit,
    plainExports,
    storeOrModuleLoad
];

function compile(
    src,
    name = 'Component',
    source = name,
    {
        store = false,
        plain = false,
        defs = [],
        defLines = [],
        defColumns = [],
        defTexts = [],
        jsNames = [],
        // The template expressions whose flag the markup reads (`unmemoized`),
        // which the instance script declares.
        rereads = [],
        lineOffset = 0,
        sourceContent = null,
        // Whether the component is compiled as a custom element.
        element = false,
        // Whether a module's body runs as the module is evaluated, with no
        // function behind a default export: the one half of a `.remote.py`.
        eager = false,
        // The names a framework reads off the module by name, exported
        // whatever binds them: a route's `load`, `actions` and options.
        // Its `load` answers SvelteKit a plain object (`liveExports`).
        read = [],
        // Whether that route module is the server's, whose `load` crosses.
        serverRoute = false,
        // Whether an imported name is one of the project's own `.py` files,
        // `'file'`, or names a directory of the project, `'package'`, asked by
        // whoever can read the file system. Without it the imports are not
        // checked.
        resolves = null,
        // The names `from m import *` brings, by the module and the level of
        // the import, asked by whoever can read the module (`publishedNames`),
        // or null when it cannot be told. Without it, a star import may bring
        // any name the framework reads.
        starNames = null,
        // The module the script takes its body from (`init`), the name's
        // unless the caller tells the body apart.
        body = virtualId(name)
    } = {}
) {
    // A component has markup, so it has the dialect; a module is a module and
    // keeps parsing as Python. Read before py2js, since `importjs` is not Python
    // and Brython would rightly refuse it.
    const component = !store && !plain;

    // Every line ends as Python ends one, `\r\n` and `\r` being `\n`: what the
    // compiler rewrites, it rewrites line by line, and kept, a line's `\r`
    // ended up inside what it wrote, `bindable((1\r))`, where Python read it
    // as a new line, and the lines the tree gave were no longer the text's.
    // Nothing moves: the `\r` stands at the end of its line.
    src = src.replace(/\r\n?/g, '\n');

    refuseGeneratedSpelling(src, source, lineOffset);

    // The common half, Brycomp's: a component's script joined with its template's
    // functions, a `.py` taken as it is, `importjs` lifted, Svelthon's signs
    // made Python (`HOST.rewrite`), the translation, and the imports the
    // runtime cannot satisfy refused. The name Python imports a module by; a
    // component is imported by nobody and keeps its path.
    //
    // In Svelthon's markup, and only there, the dot finds a key as well as an
    // attribute: the template's functions are written so before Brycomp joins
    // them (`templateDots`), with the bridge's `readAttr` and `writeAttr`. The
    // rewrite handed what the star imports bring (`starNames`).
    const host = { ...HOST, rewrite: (text, context) => HOST.rewrite(text, { ...context, starNames }) };
    const compiled = compileCommon(host, src, {
        name,
        source,
        component,
        named: component ? null : pythonModuleName(source),
        defs: defs.map((def) => templateDots(HOST, def)),
        defLines,
        defColumns,
        defTexts,
        lineOffset,
        jsNames,
        resolves,
        sourceContent
    });
    const { root, table, js, namespace, module, map, jsImports, jsImported, imported, ranges: exprLines, templateLine } = compiled;

    ({ src } = compiled);

    if (component) refuseTemplateWalrus(root._ast, table, source, exprLines);
    refuseNamespaceWrites(root._ast, table, source, exprLines, lineOffset);
    refuseImportWrites(root._ast, jsImported, source, exprLines, lineOffset);

    const foreign = foreignNames([...jsImported, ...jsNames]);

    let { props, bindables, defaulted, literals, ambiguous, annotatedAt, state, funcs, classes, deriveds, effects, inspects, reserved, bound, lines, remarked, starred } =
        surface(root._ast.body, foreign);

    // A name the module reads and no statement binds: no name, and the
    // template's read raises `NameError` as Python's does (`templateFrom`), a
    // typo among them. A star import changes nothing: what it binds finds the
    // cell, as a name imported does.
    const unwritten = plain ? [] : unboundReads(table, new Set([...state, ...foreign]), root._ast.body);

    state = [...state, ...unwritten];

    // Every prop of a component destructured by its name, as Svelte
    // destructures `let { amount = 1.5 } = $props()`, so that Svelte applies
    // its own rule to it: read again at each read while the component never
    // writes it, held in a derived of the parent's getter once it does, which
    // Svelte tells by the assignment the setter of a prop the Python writes
    // makes (`written`). And a custom element observes each, as Svelte learns
    // an element's props from the names destructured, and reads each back, as
    // `element.middle` and as the attribute `reflect` writes, from the
    // accessor it publishes for a destructured prop; a scalar the component
    // writes reaches it as JavaScript's own (`handOver`).
    //
    // Destructured plain, and not as `$bindable(1.5)`, which the author did not
    // write: Svelte refuses a bindable's default for a prop the page set
    // `undefined` (`props_invalid_value`), and an element whose page wrote
    // `element.amount = undefined` before it was connected, or again before it
    // was reconnected, never mounted.
    const plainProps = store || plain ? [] : props;

    if (!store && !plain) {
        bindables = [...props, ...bindables];
        props = [];
    }

    // Neither a store nor a plain module has a parent, so an annotation there
    // declares plain state, and $props() would be meaningless at module scope.
    if (store || plain) {
        state = [...props, ...bindables, ...state];
        props = [];
        bindables = [];

        // `$effect` needs a component to belong to, and neither has one. That is
        // exactly what `$effect.root` is for: it makes a scope of its own, which
        // is why `@effect.root` is the form a module writes. Anything else here
        // would be a function that looks reactive and is not, so it is refused
        // rather than quietly demoted, the same treatment `=>` gets in a `.py`.
        const orphan = effects.find((e) => !e.root);

        if (orphan) {
            const at = lines.get(orphan.name);
            const line = at === undefined ? undefined : at + lineOffset;

            throw refuse(
                `svelthon — \`@effect\` belongs to a component; ` +
                    `a ${plain ? '.py' : '.svelte.py'} module writes an effect with ` +
                    `\`@effect.root\`, whose name receives the destructor ` +
                    `(${line === undefined ? source : `${source}:${line}`})`,
                source,
                line
            );
        }

        // A plain module holds no signals at all, so an effect there would watch
        // nothing whatever it is spelled.
        if (plain && effects.length) {
            throw refuse(
                `svelthon — a plain .py module has no reactive state, so ` +
                    `\`@effect.root\` would watch nothing; move it to a .svelte.py (${source})`,
                source
            );
        }
    }

    // A plain module has no signals at all, so a @derived cannot be one either:
    // it becomes a function the accessor calls on every read. Same semantics,
    // read the name and get the result, minus the memoisation nothing observes.
    const plainDeriveds = plain ? deriveds : [];
    if (plain) deriveds = [];

    // Lifecycle by convention, mapped onto a single $effect: its body runs once
    // after the DOM exists, its teardown when the component goes away. Both
    // names stay ordinary functions, nothing stops Python calling them too.
    //
    // A hook is whatever the name holds once the script has run, however the
    // name was bound: a `def`, a value bound by `=`, `on_mount = lambda: …`, a
    // derived, `on_destroy => cleanup`, a prop, a name imported from JavaScript
    // by the script or by the `<script module>`, where only the first two were
    // asked and the others were never called; and any other binding, a root
    // under `@effect.root`, whose name holds its destructor, among them
    // (`bound`). Read off the `def`'s own binding, or off the name's, or, for a
    // name no JavaScript binding holds, off the namespace, where it is
    // undefined when nothing bound it.
    const defined = (hook) => funcs.some((f) => f.name === hook);
    const holdsHook = (hook) =>
        state.includes(hook) ||
        [...bindables, ...deriveds].some((one) => (one.name ?? one) === hook) ||
        foreign.has(hook);
    // Or written as a prop may be (`writtenProps`), by a function that declares
    // it `global`, or maybe by a star import.
    const hookWrites = writtenProps(table, root._ast.body, ['on_mount', 'on_destroy'], {});
    const lifecycle = (hook) => !store && (defined(hook) || holdsHook(hook) || bound.includes(hook) || starred || hookWrites.has(hook));
    const hook = (name) => (defined(name) ? fn(name) : holdsHook(name) ? name : `${NS}.${name}`);

    // A component free to define its own `publish` or `derived` keeps it.
    // Two lists, and they answer two different questions.
    //
    // `emitted` is what the generated script declares in JavaScript, one binding
    // per reactive name. Anything that must not collide with a `let` or a `const`
    // reads this one.
    //
    // `declared` is every word the author took, however they wrote it. Whether a
    // helper may be injected over a name, and whether a locked word has been
    // redefined, are questions about the author's text and not about signals.
    const emitted = [
        ...bindables, ...state, ...funcs, ...deriveds, ...effects, ...inspects
    ].map((n) => n.name || n);

    const declared = [...new Set([...emitted, ...bound])];

    refuseLocked([...declared, ...reserved], !plain && !store, source, lines, lineOffset);
    refuseReserved(HOST, reserved, source, lines, lineOffset);
    refuseRemarked(remarked, source, lines, lineOffset);
    // What the author took, an `importjs {inspect}` or a function of the
    // `<script module>` among them, is no rune.
    const theirs = new Set([...declared, ...foreign]);
    refuseNestedRunes(root._ast.body, source, lineOffset, theirs, table);
    refuseMisplacedMarkers(root._ast.body, source, lineOffset, theirs, component, table);

    // Functions by default, what a framework calls by name. A module that wants
    // to export values says so with `__all__`, exactly as it would to a Python
    // caller. SvelteKit is strict about it: a `+page.server.py` exporting
    // anything but load/actions/prerender/… is refused, and rightly so.
    //
    // And what the framework reads off it by name (`read`), whatever binds it:
    // `load = make_loader("…")`, `from loaders import load` or `ssr = False`
    // was a page answered with no data, and no word said. A star import may
    // bind any of them, as JavaScript's `export *` hands them on; and so may
    // `__js__`, a `transport` of JavaScript's in a module of hooks.
    const declaration = declaredExports(HOST, root._ast, table, source, lineOffset, src);
    const listed = declaration === null ? null : declaration.names;
    const binds = moduleBinds(table);
    // Of what a star import may bind, what it does bring when the modules it
    // reads are known (`broughtByStars`): every name the framework reads was
    // exported, and SvelteKit, which counts a route's methods by the names its
    // module holds, answered a 405 allowing seven methods where the module had
    // one.
    const brought = starred ? broughtByStars(root._ast.body, starNames) : new Set();
    const exported =
        listed ??
        [
            ...new Set([
                ...funcs.map((f) => f.name),
                ...read.filter((n) => (brought === null ? starred : brought.has(n)) || binds.has(n) || jsImported.includes(n))
            ])
        ];

    // What the list names that the module cannot export (Brycomp's
    // `exportChecks`); with a `from m import *`, a name not yet bound waits
    // until the module has run.
    const { unbound, line, listedAt } = exportChecks(HOST, { declaration, declared, binds, jsImported, starred, source });

    // A `@derived` of a plain module is a call made at every read, and an export
    // is a value JavaScript keeps: it would go on reading what the call gave at
    // import. Svelte refuses to export derived state from a module for that
    // reason, `derived_invalid_export`, and so does this, with its advice.
    const exportedDerived = (listed ?? []).find((n) => plainDeriveds.some((d) => d.name === n));

    if (exportedDerived !== undefined) {
        throw refuse(
            `svelthon — \`__all__\` names \`${exportedDerived}\`, a \`@derived\`, which a module ` +
                `cannot export: JavaScript would keep the value it had when it was read. To expose ` +
                `the current value, export a function returning it (${listedAt}).`,
            source,
            line
        );
    }

    const isFunction = (name) => funcs.some((f) => f.name === name);

    // What the store publishes and the compiler gave no signal: a class, the
    // destructor of an `@effect.root`, a name an import brought, one a star
    // import brought. A store reads it off the namespace, as a `.py` does. What
    // `__all__` lists, or, with none, every name the module binds: the store
    // publishes every name it has, and its directives are none of them.
    const unsignalled = (listed ?? (store ? [...new Set([...binds, ...jsImported])].filter((n) => !DIRECTIVES.has(n)) : [])).filter(
        (n) => !state.includes(n) && !deriveds.some((d) => d.name === n) && !isFunction(n)
    );

    // And of the names it reads, only those something binds, a statement or a
    // star import: a name nothing binds was a key of the store, `'missing' in
    // store` true and `Object.keys` listing it, where Python's `hasattr` is
    // false.
    const readOnly = store && listed === null ? state.filter((n) => !binds.has(n) && !jsImported.includes(n)) : [];
    const namespaceBound = writtenProps(table, root._ast.body, readOnly, annotatedAt);
    const nothingBinds = new Set(starred ? [] : readOnly.filter((n) => !namespaceBound.has(n)));

    // Everything the sections read, gathered once. Nothing is computed here:
    // the whole of `compile()` above this line is the reading, and everything
    // below it is the writing.
    const c = {
        name,
        body,
        source,
        lineOffset,
        // How a Python line becomes a file line, read by `pyError`: the offset
        // alone, or the offset with the template functions' ranges. Without
        // the text of each expression, which only a compile error quotes: in
        // the script, `f"<script>{name}</script>"` closed it.
        lines: exprLines.length ? { offset: lineOffset, ranges: exprLines.map((range) => range.slice(0, 4)) } : lineOffset,
        templateLine,
        unwritten,
        store,
        plain,
        eager,
        namespace,
        js,
        rereads,
        // Every name the module reads as a global (`globalReads`). What decides
        // whether `host` and `props_id` are bound at all: each is bound only
        // where the name is actually read, `props_id` because its value must be
        // computed at the top level rather than lazily, `host` because Svelte
        // refuses `$host()` outright in a component that is not a custom
        // element. A name and not a text, which would match a Python string,
        // `role = "host"`, and emit `$host()` where Svelte refuses it.
        names: globalReads(table),
        declared,
        emitted,
        // Whether a name belongs to the module's public surface. `__all__` when
        // the module wrote one, everything when it did not.
        published: (name) => (listed === null ? !nothingBinds.has(name) : listed.includes(name)),
        listsAll: listed !== null,
        imported,
        bindables,
        defaulted,
        literals,
        ambiguous,
        annotatedAt,
        written: writtenProps(table, root._ast.body, plainProps, annotatedAt),
        // A custom element publishes an accessor per name the props
        // destructure, so it reads no parent's value by a second one.
        element: element && !store && !plain,
        plainProps,
        state,
        funcs,
        classes,
        deriveds,
        effects,
        inspects,
        starred,
        unbound: starred ? unbound : [],
        listedAt,
        unsignalled,
        plainDeriveds,
        // How many statements call a marker of a declaration, each read as
        // its own (`translateMarkers`).
        marked: runeMarkerWords(root._ast.body, (one) => foreign.has(one)).length,
        jsImports,
        jsImported,
        jsNames,
        foreign: [...foreign],
        exported,
        loaded: read.includes('load'),
        acted: read.includes('actions'),
        serverRoute,
        isFunction,
        lifecycle,
        hook
    };

    const script = (plain ? PLAIN_SECTIONS : COMPONENT_SECTIONS)
        .flatMap((section) => section(c))
        .join('\n');

    return {
        script,
        module,
        map,
        imports: imported
    };
}

const VIRTUAL_PREFIX = 'virtual:svelthon/';

const virtualId = (name) => VIRTUAL_PREFIX + name;

// The type Svelte converts a custom element's attribute to, by the annotation
// that declares the prop: the annotation is the interface.
const ELEMENT_TYPES = {
    int: 'Number',
    float: 'Number',
    bool: 'Boolean',
    list: 'Array',
    tuple: 'Array',
    dict: 'Object',
    str: 'String'
};

// Every name an `importjs` binds, whatever it imports: a component tag under
// one of them is the import itself, whose language its file tells.
function importedNames(src, where) {
    try {
        return takeImportJs(HOST, src, where, 0, true).imports.flatMap((one) => one.entries.map((entry) => entry.local));
    } catch {
        return [];
    }
}

// The script alone, read before the compile by what has to know what it
// declares: parsed with its signs rewritten as the compile rewrites them, and
// the names JavaScript brings in (`theirs`), which `surface` sets apart, the
// `<script module>`'s (`jsNames`) as the compile has them. A script that does
// not parse gives null: the compile says why. A `.py` is read as the compile
// reads one, no `importjs` and no component's signs (`component`).
//
// And what it imports from JavaScript (`from`), in the compile's order
// (`jsImportsOf`): what `__js__` declares, then the `importjs` lines.
function readScript(src, where, jsNames = [], component = true) {
    try {
        const lifted = takeImportJs(HOST, $B.unindent(src), where, 0, component);
        const theirs = foreignNames([...lifted.imports.flatMap((one) => one.entries.map((e) => e.local)), ...jsNames]);
        const body = takeArrows(lifted.source, where, 0, component, theirs, jsNames);
        const tree = $B._PyPegen.run_parser(new $B.Parser(body, where, 'file'));
        const declared = declaredJsImports(HOST, tree, symbolTable(tree, where), where);

        for (const one of declared) {
            for (const name of one.names) theirs.add(name);
        }

        return { tree, theirs, from: [...declared, ...lifted.imports].map((one) => one.from) };
    } catch {
        return null;
    }
}

// What the script declares, `surface`'s answer, which the compile acts on: its
// props, its deriveds and the rest. What the markup pass asks before it reads a
// name ahead of an expression. Null for a script that does not parse.
function scriptSurface(src, jsNames = []) {
    const read = readScript(src, '<script>', jsNames);

    return read === null ? null : surface(read.tree.body, read.theirs);
}

// The names of a script whose read runs code, off what it declares
// (`scriptSurface`): a derived, which runs its body when what it reads has
// changed, and a prop, bindable or not, which runs what the parent wrote for it.
const runningNames = ({ props, bindables, deriveds }) => [...props, ...bindables, ...deriveds.map((one) => one.name)];

// A component's props and the Svelte type of each, for a custom element: Svelte
// learns what to observe from a destructured `$props()`, which Svelthon does not
// write, or from `customElement.props`, which this fills. Read off the script
// alone (`readScript`). A script that does not parse declares nothing here.
function elementProps(src, jsNames = []) {
    const read = readScript(src, '<props>', jsNames);

    if (read === null) return [];

    const { tree, theirs } = read;

    // Which names are props is `surface`'s answer, the one the compile acts on;
    // what is read here is only the type each annotation names, anywhere a
    // prop can be declared.
    const types = new Map();
    const annotations = (statements) => {
        for (const node of statements) {
            if (node instanceof $B.ast.AnnAssign && node.target instanceof $B.ast.Name) {
                const annotation = node.annotation instanceof $B.ast.Subscript ? node.annotation.value : node.annotation;
                // The table's own names: `constructor` is on its prototype.
                if (annotation instanceof $B.ast.Name) {
                    types.set(node.target.id, Object.hasOwn(ELEMENT_TYPES, annotation.id) ? ELEMENT_TYPES[annotation.id] : undefined);
                }
            }

            if (node instanceof $B.ast.FunctionDef || node instanceof $B.ast.AsyncFunctionDef || node instanceof $B.ast.ClassDef) {
                continue;
            }

            for (const key of BODIES) if (node[key]) annotations(node[key]);
        }
    };

    annotations(tree.body);

    const { props, bindables } = surface(tree.body, theirs);

    return [...props, ...bindables].map((name) => ({ name, type: types.get(name) }));
}

const RUNES = HOST.runes;

export {
    compile,
    MODULE_READERS,
    RUNES,
    bridgeHooks,
    VIRTUAL_PREFIX,
    virtualId,
    pythonModuleName,
    elementProps,
    scriptSurface,
    runningNames,
    PY_NAME,
    componentImports,
    importedFile,
    importedNames,
    publishedNames
};
