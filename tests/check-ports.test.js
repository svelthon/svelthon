// @vitest-environment node
//
// The checks run outside the suite, `test:browser`, `test:hmr` and `test:kit`,
// each on ports of its own: run beside one another, as two sessions on one
// repository run them, the kit's development server took the HMR check's
// port, and its nested one the browser check's, and each read the other's
// pages, an error the change under test never made. And one at a time in a
// working copy, whose files each writes or serves: two HMR checks at once,
// the second backed up the first's edit of the demo and wrote it back for
// good. The lock is the working copy's directory: on package.json, an
// editor's save replaced the file, and the next check locked another.
import { test, expect } from 'vitest';
import { readFileSync } from 'node:fs';

const SCRIPTS = ['browser-check.sh', 'hmr-check.sh', 'kit-check.sh'];
const read = (script) => readFileSync(`scripts/${script}`, 'utf8');

const ports = (script) => {
    const text = read(script);
    const base = Number(text.match(/^PORT=\$\{PORT:-(\d+)\}$/m)[1]);
    const offsets = [0, ...[...text.matchAll(/\$\(\(PORT \+ (\d+)\)\)/g)].map((one) => Number(one[1]))];

    return [...new Set(offsets)].map((offset) => base + offset);
};

// Where the lock is taken, and where the script first runs a command that
// writes a file or starts a server.
const locked = (script) => {
    const text = read(script);

    return [text.search(/^exec 9<\.$/m), text.search(/^(?:cp|rm|node|npx|node_modules|\(cd) /m)];
};

test('each check outside the suite runs on ports of its own, alone in its working copy', () => {
    const taken = SCRIPTS.flatMap(ports);

    expect(taken.filter((port, at) => taken.indexOf(port) !== at)).toEqual([]);
    expect(SCRIPTS.filter((script) => {
        const [lock, first] = locked(script);

        return lock === -1 || (first !== -1 && first < lock);
    })).toEqual([]);
});
