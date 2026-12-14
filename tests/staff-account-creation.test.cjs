const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appSource = fs.readFileSync(
    path.join(__dirname, '..', 'app.js'),
    'utf8'
);
const adminProfilesSource = fs.readFileSync(
    path.join(__dirname, '..', 'supabase', 'functions', 'admin-profiles', 'index.ts'),
    'utf8'
);
const passwordChangeSource = fs.readFileSync(
    path.join(__dirname, '..', 'supabase', 'functions', 'complete-password-change', 'index.ts'),
    'utf8'
);

function createStaffPageContext(responses) {
    let randomByte = 1;
    const passwordInput = {
        value: '',
        disabled: true,
        required: false,
        focus() {}
    };
    const elements = {
        'staff-grid-container': { innerHTML: '' },
        'staff-search-input': { value: '' },
        'staff-account-name': { value: 'Retry Test Account', focus() {} },
        'staff-account-email': { value: 'retry-test@example.test' },
        'staff-account-role': { value: 'clinic_staff' },
        'staff-account-specialization': { value: '' },
        'staff-account-password': passwordInput,
        'staff-account-modal': { hidden: true, setAttribute() {} },
        'staff-account-form': {
            reset() {
                passwordInput.value = '';
            }
        },
        'staff-account-create-fields': {
            hidden: false,
            querySelectorAll() {
                return [];
            }
        },
        'staff-account-password-field': { hidden: true },
        'staff-account-password-requirements': { hidden: true },
        'staff-account-setup-note': { hidden: true },
        'staff-account-reset-target': { hidden: true, textContent: '' },
        'staff-account-modal-title': { textContent: '' },
        'staff-account-password-label': { textContent: '' },
        'staff-account-submit': { disabled: false, textContent: 'Create Account' },
        'staff-account-message': { hidden: true, textContent: '' },
        'staff-account-specialization-field': { hidden: true },
        'staff-account-specialization': { disabled: false, value: '' }
    };
    const context = vm.createContext({
        window: {
            addEventListener() {},
            crypto: {
                randomUUID() {
                    return '00000000-0000-4000-8000-000000000001';
                },
                getRandomValues(values) {
                    for (let index = 0; index < values.length; index += 1) {
                        values[index] = randomByte++ % 248;
                    }
                    return values;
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
    const requests = [];
    context.db = {
        functions: {
            async invoke(functionName, { body }) {
                requests.push({ functionName, body });
                return responses.shift();
            }
        }
    };
    context.refreshManagedStaffDirectory = async () => {};
    context.showToast = () => {};
    context.setStaffAccountPasswordRequirements = () => ({
        length: true,
        lower: true,
        upper: true,
        number: true
    });

    return { context, elements, requests };
}

function submitEvent() {
    return {
        preventDefault() {},
        currentTarget: {
            checkValidity() {
                return true;
            }
        }
    };
}

test('partial account creation retries with the same request ID', async () => {
    const { context, elements, requests } = createStaffPageContext([
        {
            data: null,
            error: {
                message: 'Confirmation email could not be sent.',
                context: {
                    async json() {
                        return {
                            accountCreated: true,
                            error: 'Confirmation email could not be sent.'
                        };
                    }
                }
            }
        },
        {
            data: { confirmationEmailSent: true },
            error: null
        }
    ]);

    await context.submitStaffAccountForm(submitEvent());
    const requestId = requests[0].body.requestId;
    assert.equal(requests[0].body.action, 'create');
    assert.equal('temporaryPassword' in requests[0].body, false);
    assert.match(elements['staff-account-message'].textContent, /remains unconfirmed/);
    assert.equal(vm.runInContext('staffAccountRequestId', context), requestId);

    await context.submitStaffAccountForm(submitEvent());

    assert.equal(requests.length, 2);
    assert.deepEqual(requests.map(request => request.body.requestId), [requestId, requestId]);
    assert.equal(vm.runInContext('staffAccountRequestId', context), null);
});

test('create uses an email setup link while reset auto-generates a temporary password', () => {
    const { context, elements } = createStaffPageContext([]);
    context.openStaffAccountModal('create');
    assert.equal(elements['staff-account-password'].value, '');
    assert.equal(elements['staff-account-password'].disabled, true);
    assert.equal(elements['staff-account-password'].required, false);
    assert.equal(elements['staff-account-password-field'].hidden, true);
    assert.equal(elements['staff-account-setup-note'].hidden, false);

    vm.runInContext(
        `staffAccountRequestId = '00000000-0000-4000-8000-000000000002';`,
        context
    );
    context.closeStaffAccountModal();
    assert.equal(elements['staff-account-password'].value, '');
    context.openStaffAccountModal('create');
    assert.equal(elements['staff-account-password'].value, '');

    vm.runInContext(
        `appData.staffDirectory = [{ staff_id: 146, name: 'Reset Test Account' }];`,
        context
    );
    context.openStaffAccountModal('reset', 146);
    const resetPassword = elements['staff-account-password'].value;
    assert.equal(elements['staff-account-password-field'].hidden, false);
    assert.equal(elements['staff-account-setup-note'].hidden, true);
    assert.equal(resetPassword.length, 18);
    assert.match(resetPassword, /[a-z]/);
    assert.match(resetPassword, /[A-Z]/);
    assert.match(resetPassword, /\d/);
});

test('new accounts use a private random password and email-confirmed setup flag', () => {
    assert.match(adminProfilesSource, /password:\s*generateInitialAuthPassword\(\)/);
    assert.match(adminProfilesSource, /app_metadata:\s*\{\s*role,\s*password_setup_pending:\s*true\s*\}/);
    assert.match(adminProfilesSource, /const emailSent = await sendConfirmationEmail\(email\)/);
    assert.match(
        passwordChangeSource,
        /setupWithEmailLink\s*&&\s*\(\s*!user\.email_confirmed_at\s*\|\|\s*user\.app_metadata\?\.password_setup_pending !== true\s*\)/
    );
    assert.match(passwordChangeSource, /password_setup_pending:\s*false/);
});
