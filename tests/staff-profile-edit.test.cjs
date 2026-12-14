const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appSource = fs.readFileSync(
    path.join(__dirname, '..', 'app.js'),
    'utf8'
);
const settingsSource = fs.readFileSync(
    path.join(__dirname, '..', 'settings.html'),
    'utf8'
);
const functionStart = appSource.indexOf('async function saveStaffProfileEditor(event) {');
const functionEnd = appSource.indexOf(
    'async function refreshManagedStaffDirectory()',
    functionStart
);
if (functionStart === -1 || functionEnd === -1) {
    throw new Error('Could not locate saveStaffProfileEditor in app.js');
}

function createProfileEditorContext({ linkedAccount, status = 'active' }) {
    const staff = {
        staff_id: 146,
        name: 'Test Staff',
        email: linkedAccount ? 'test-staff@example.test' : '',
        role: 'clinic_staff',
        specialty: '',
        status,
        has_auth_account: linkedAccount
    };
    const elements = {
        'staff-profile-name': { value: 'Updated Test Staff' },
        'staff-profile-email': {
            value: linkedAccount ? 'updated-staff@example.test' : '',
            disabled: !linkedAccount
        },
        'staff-profile-role': { value: 'doctor' },
        'staff-profile-specialization': { value: 'Pediatrics' },
        'staff-profile-save': { disabled: false },
        'staff-profile-error': { textContent: '', hidden: false }
    };
    const form = {
        checkValidity() {
            return true;
        },
        reportValidity() {}
    };
    let requestBody;
    const context = vm.createContext({
        currentUserRole: 'admin',
        staffProfileEditTargetId: 146,
        appData: { staffDirectory: [staff] },
        document: {
            getElementById(id) {
                return elements[id] || null;
            }
        },
        showStaffProfileEditorError() {},
        callAdminProfiles(body) {
            requestBody = body;
            return Promise.resolve({
                profile: {
                    staff_id: 146,
                    full_name: 'Updated Test Staff',
                    email: linkedAccount ? 'updated-staff@example.test' : '',
                    role: 'doctor',
                    status,
                    specialization: 'Pediatrics',
                    has_auth_account: linkedAccount
                }
            });
        },
        updateSignedInProfileAfterStaffEdit() {},
        renderStaffDirectory() {},
        closeStaffProfileEditor() {},
        showToast() {},
        console: { error() {} }
    });

    vm.runInContext(appSource.slice(functionStart, functionEnd), context);
    return {
        context,
        elements,
        getRequestBody: () => requestBody,
        form
    };
}

test('staff profile edit submits a string profile ID and preserves status', async () => {
    const { context, getRequestBody, form } = createProfileEditorContext({
        linkedAccount: true,
        status: 'inactive'
    });

    await context.saveStaffProfileEditor({
        preventDefault() {},
        currentTarget: form
    });

    assert.equal(getRequestBody().action, 'update');
    assert.equal(getRequestBody().staffId, '146');
    assert.equal(getRequestBody().profile.full_name, 'Updated Test Staff');
    assert.equal(getRequestBody().profile.email, 'updated-staff@example.test');
    assert.equal(getRequestBody().profile.role, 'doctor');
    assert.equal(getRequestBody().profile.specialization, 'Pediatrics');
    assert.equal(getRequestBody().profile.status, 'inactive');
});

test('staff profile edit omits email changes for an unlinked profile', async () => {
    const { context, getRequestBody, form } = createProfileEditorContext({
        linkedAccount: false
    });

    await context.saveStaffProfileEditor({
        preventDefault() {},
        currentTarget: form
    });

    assert.equal(getRequestBody().profile.email, '');
    assert.equal(getRequestBody().staffId, '146');
});

test('settings no longer exposes the staff profile editor', () => {
    assert.doesNotMatch(settingsSource, /<select[^>]+id="settings-profile-select"/);
    assert.doesNotMatch(settingsSource, /id="settings-profile-fields"/);
});
