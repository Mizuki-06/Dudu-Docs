const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appSource = fs.readFileSync(
    path.join(__dirname, '..', 'app.js'),
    'utf8'
);

function createStaffPageContext() {
    const container = { innerHTML: '' };
    const elements = {
        'staff-grid-container': container,
        'staff-search-input': { value: '' },
        'staff-account-password': { value: 'TemporaryPassword7' },
        'staff-account-submit': { disabled: false, textContent: 'Reset Password' },
        'staff-account-message': { hidden: true, textContent: '' }
    };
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
        document: {
            body: { dataset: { page: 'staff' } },
            getElementById(id) {
                return elements[id] || null;
            },
            querySelectorAll() {
                return [];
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
    return { context, container, elements };
}

test('admins can reset linked accounts whether or not a password change is already required', () => {
    const { context, container } = createStaffPageContext();
    vm.runInContext(`
        currentUserRole = 'admin';
        staffDirectoryFilters.role = 'all';
        staffDirectoryFilters.status = 'all';
        appData.staffAvailability = [];
        appData.staffDirectory = [
            {
                staff_id: 101,
                name: 'New Account',
                role: 'clinic_staff',
                status: 'active',
                has_auth_account: true,
                must_change_password: true
            },
            {
                staff_id: 102,
                name: 'Existing Account',
                role: 'clinic_staff',
                status: 'inactive',
                has_auth_account: true,
                must_change_password: false
            },
            {
                staff_id: 103,
                name: 'Unlinked Profile',
                role: 'clinic_staff',
                status: 'active',
                has_auth_account: false,
                must_change_password: false
            }
        ];
        renderStaffDirectory();
    `, context);

    assert.match(container.innerHTML, /data-reset-staff-password="101"/);
    assert.match(container.innerHTML, /data-reset-staff-password="102"/);
    assert.doesNotMatch(container.innerHTML, /data-reset-staff-password="103"/);

    vm.runInContext("currentUserRole = 'clinic_staff'; renderStaffDirectory();", context);
    assert.doesNotMatch(container.innerHTML, /data-reset-staff-password=/);
});

test('reset submits a string profile ID and exposes loading and error states', async () => {
    const { context, elements } = createStaffPageContext();
    let resolveRequest;
    let requestBody;
    context.db = {
        functions: {
            invoke(_functionName, { body }) {
                requestBody = body;
                return new Promise(resolve => {
                    resolveRequest = resolve;
                });
            }
        }
    };
    vm.runInContext(`
        staffAccountMode = 'reset';
        staffAccountTargetId = 146;
    `, context);

    const submitPromise = context.submitStaffAccountForm({
        preventDefault() {},
        currentTarget: {
            checkValidity() {
                return true;
            }
        }
    });

    assert.equal(requestBody.action, 'reset-password');
    assert.equal(requestBody.staffId, '146');
    assert.equal(elements['staff-account-submit'].disabled, true);
    assert.equal(elements['staff-account-submit'].textContent, 'Resetting...');

    resolveRequest({
        data: null,
        error: { message: 'Reset was rejected.' }
    });
    await submitPromise;

    assert.equal(elements['staff-account-submit'].disabled, false);
    assert.equal(elements['staff-account-submit'].textContent, 'Reset Password');
    assert.equal(elements['staff-account-message'].hidden, false);
    assert.equal(elements['staff-account-message'].textContent, 'Reset was rejected.');
});
