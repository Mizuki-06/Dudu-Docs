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

function createPasswordChangePageContext(setupPending) {
    let submitHandler;
    let requestBody;
    const redirects = [];
    const elements = {
        'password-change-form': {
            addEventListener(eventName, handler) {
                if (eventName === 'submit') submitHandler = handler;
            },
            reset() {}
        },
        'password-change-current': {
            value: setupPending ? '' : 'TemporaryPassword7',
            required: true,
            addEventListener() {}
        },
        'password-change-current-field': { hidden: false },
        'password-change-new': {
            value: 'NewSecurePassword8',
            addEventListener() {}
        },
        'password-change-confirm': {
            value: 'NewSecurePassword8',
            addEventListener() {}
        },
        'password-change-message': { textContent: '', hidden: true },
        'password-change-submit': { disabled: false, textContent: 'Update Password' },
        'password-change-title': { textContent: '' },
        'password-change-description': { textContent: '' },
        'password-change-signout': { addEventListener() {} }
    };
    const context = vm.createContext({
        window: {
            addEventListener() {},
            location: {
                replace(destination) {
                    redirects.push(destination);
                }
            },
            sessionStorage: {
                getItem() {
                    return null;
                },
                setItem() {}
            }
        },
        document: {
            body: { dataset: { page: 'change-password' } },
            getElementById(id) {
                return elements[id] || null;
            },
            querySelectorAll() {
                return [];
            },
            querySelector() {
                return null;
            }
        },
        localStorage: {
            getItem() {
                return null;
            },
            removeItem() {},
            setItem() {}
        },
        sessionStorage: {
            getItem() {
                return null;
            },
            clear() {}
        },
        console
    });

    vm.runInContext(appSource, context);
    vm.runInContext(
        `currentAuthUser = {
            id: 'staff-user',
            app_metadata: { password_setup_pending: ${setupPending} }
        };`,
        context
    );
    context.clearSensitiveApplicationData = () => {};
    context.db = {
        functions: {
            async invoke(_functionName, { body }) {
                requestBody = body;
                return {
                    data: { success: true, requireFreshLogin: true },
                    error: null
                };
            }
        },
        auth: {
            async signOut() {
                return { error: null };
            }
        }
    };
    context.initializePasswordChangePage();

    return {
        context,
        elements,
        redirects,
        getRequestBody: () => requestBody,
        submit: () => submitHandler({ preventDefault() {} })
    };
}

test('confirmed new accounts set their password without receiving a temporary password', async () => {
    const {
        elements,
        redirects,
        getRequestBody,
        submit
    } = createPasswordChangePageContext(true);

    assert.equal(elements['password-change-current-field'].hidden, true);
    assert.equal(elements['password-change-current'].required, false);
    assert.equal(elements['password-change-title'].textContent, 'Set your password');
    await submit();

    assert.deepEqual(JSON.parse(JSON.stringify(getRequestBody())), {
        setupWithEmailLink: true,
        newPassword: 'NewSecurePassword8'
    });
    assert.deepEqual(redirects, ['index.html?password=changed']);
});

test('password resets still require the current temporary password', async () => {
    const {
        elements,
        getRequestBody,
        submit
    } = createPasswordChangePageContext(false);

    assert.equal(elements['password-change-current-field'].hidden, false);
    assert.equal(elements['password-change-current'].required, true);
    await submit();

    assert.deepEqual(JSON.parse(JSON.stringify(getRequestBody())), {
        currentPassword: 'TemporaryPassword7',
        newPassword: 'NewSecurePassword8'
    });
});
