const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

function createAppContext(page, staff) {
    const redirects = [];
    const removedStorageKeys = [];
    const context = vm.createContext({
        window: {
            addEventListener() {},
            sessionStorage: {
                getItem() {
                    return null;
                },
                setItem() {}
            },
            location: {
                replace(destination) {
                    redirects.push(destination);
                }
            }
        },
        document: {
            body: { dataset: { page } },
            querySelectorAll() {
                return [];
            }
        },
        localStorage: {
            removeItem(key) {
                removedStorageKeys.push(key);
            },
            getItem() {
                return null;
            }
        },
        sessionStorage: {
            getItem() {
                return null;
            }
        },
        console
    });

    vm.runInContext(appSource, context);
    context.db = {
        auth: {
            async getUser() {
                return { data: { user: { id: 'staff-user', email: 'staff@example.com' } }, error: null };
            },
            mfa: {
                async getAuthenticatorAssuranceLevel() {
                    return {
                        data: { currentLevel: 'aal1', nextLevel: 'aal1' },
                        error: null
                    };
                }
            }
        },
        from() {
            const query = {
                select() {
                    return query;
                },
                eq() {
                    return query;
                },
                async maybeSingle() {
                    return { data: staff, error: null };
                }
            };
            return query;
        }
    };

    return { context, redirects, removedStorageKeys };
}

test('mandatory-password-change accounts are redirected before clinic access', async () => {
    const staff = {
        staff_id: 7,
        full_name: 'Clinic Admin',
        role: 'admin',
        status: 'active',
        must_change_password: true
    };
    const { context, redirects, removedStorageKeys } =
        createAppContext('dashboard', staff);

    await assert.rejects(
        context.initializeAuthenticatedUser(),
        /A password change is required/
    );

    assert.deepEqual(redirects, ['change-password.html']);
    assert.deepEqual(removedStorageKeys, ['babydududocs_current_user']);
});

test('mandatory-password-change accounts can initialize only on the change page', async () => {
    const staff = {
        staff_id: 7,
        full_name: 'Clinic Admin',
        role: 'admin',
        status: 'active',
        must_change_password: true
    };
    const { context, redirects } = createAppContext('change-password', staff);

    await context.initializeAuthenticatedUser();

    assert.deepEqual(redirects, []);
    assert.equal(vm.runInContext('currentStaff.must_change_password', context), true);
    assert.equal(vm.runInContext('currentUserRole', context), 'admin');
});

test('new password requirements enforce length, mixed case, and a digit', () => {
    const context = vm.createContext({
        window: {
            addEventListener() {},
            sessionStorage: {
                getItem() {
                    return null;
                },
                setItem() {}
            }
        },
        document: {}
    });
    vm.runInContext(appSource, context);

    const valid = vm.runInContext(
        "getPasswordRequirementState('NewSecurePassword7')",
        context
    );
    const invalid = vm.runInContext(
        "getPasswordRequirementState('short')",
        context
    );

    assert.deepEqual(JSON.parse(JSON.stringify(valid)), {
        length: true,
        lower: true,
        upper: true,
        number: true
    });
    assert.deepEqual(JSON.parse(JSON.stringify(invalid)), {
        length: false,
        lower: true,
        upper: false,
        number: false
    });
});
