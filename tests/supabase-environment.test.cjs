const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const clientSource = fs.readFileSync(
    path.join(__dirname, '..', 'supabaseClient.js'),
    'utf8'
);

function createClientForHost(hostname) {
    const calls = [];
    const context = vm.createContext({
        window: {
            location: { hostname },
            supabase: {
                createClient(...args) {
                    calls.push(args);
                    return {};
                }
            }
        }
    });

    vm.runInContext(clientSource, context);
    return calls;
}

test('localhost and 127.0.0.1 use local Supabase with an isolated Auth session', () => {
    for (const hostname of ['localhost', '127.0.0.1']) {
        const calls = createClientForHost(hostname);

        assert.equal(calls.length, 1);
        assert.equal(calls[0][0], 'http://127.0.0.1:54321');
        assert.match(calls[0][1], /^eyJ/);
        assert.equal(
            calls[0][2].auth.storageKey,
            'babydududocs-local-auth-token'
        );
    }
});

test('GitHub Pages keeps the production project and its existing Auth session key', () => {
    const calls = createClientForHost('mizuki-06.github.io');

    assert.equal(calls.length, 1);
    assert.equal(
        calls[0][0],
        'https://xqgyzdezqemmjybntkpw.supabase.co'
    );
    assert.equal(calls[0][1], 'sb_publishable_a79jfX4a3xrGAClerGQitg_KWnJWduA');
    assert.equal(
        calls[0][2].auth.storageKey,
        'sb-xqgyzdezqemmjybntkpw-auth-token'
    );
});

test('unrecognized hosts fail closed instead of selecting production', () => {
    assert.throws(
        () => createClientForHost('preview.example.com'),
        /refusing to select a Supabase environment/
    );
});
