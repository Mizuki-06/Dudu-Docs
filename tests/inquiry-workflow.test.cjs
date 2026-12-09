const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const inquiryAttemptsStorageKey = 'babydududocs_inquiry_send_attempts';
const sessionStorage = {
    values: new Map(),
    getItem(key) { return this.values.has(key) ? this.values.get(key) : null; },
    setItem(key, value) { this.values.set(key, String(value)); },
    removeItem(key) { this.values.delete(key); },
    clear() { this.values.clear(); }
};

function createAppContext(storage = sessionStorage) {
    const appContext = vm.createContext({
        window: { addEventListener() {}, open() {}, sessionStorage: storage },
        document: { getElementById() { return null; }, querySelectorAll() { return []; } },
        URLSearchParams
    });
    vm.runInContext(appSource, appContext);
    return appContext;
}

function resetInquiryAttempts(appContext = context) {
    appContext.window.sessionStorage.clear();
    vm.runInContext('inquirySendAttempts.clear()', appContext);
}

const context = createAppContext();

test('dashboard inquiry total matches the inquiries collection', () => {
    const totalInquiries = { textContent: '' };
    context.document.getElementById = id => id === 'dashboard-total-inquiries' ? totalInquiries : null;
    vm.runInContext(`
        appData.inquiries = [{ id: 1 }, { id: 2 }, { id: 3 }];
        renderWeeklyTrafficChart = () => {};
        renderReportMetrics = () => {};
        renderDashboardMetrics();
    `, context);

    assert.equal(totalInquiries.textContent, '3');
});

test('selected inquiry shows a locked recipient, reply subject, and legacy Gmail fallback', () => {
    const inquiryContainer = { innerHTML: '', addEventListener() {} };
    const detailContainer = { innerHTML: '', addEventListener() {} };
    const inquiryCount = { textContent: '' };
    context.document.getElementById = id => ({
        'inquiry-list-container': inquiryContainer,
        'inquiry-detail-container': detailContainer,
        'inquiry-count': inquiryCount
    })[id] || null;

    vm.runInContext(`
        appData.inquiries = [{
            id: 7,
            patient: 'Taylor',
            email: 'patient@example.com',
            question: 'Can I book an appointment?',
            subject: 'Appointment question',
            category: 'Appointment',
            status: 'Pending',
            responseStatus: 'pending',
            resolutionStatus: 'open',
            createdAt: '2026-12-04T10:00:00.000Z'
        }];
        selectedInquiryId = 7;
        renderInquiriesAndFeedback();
    `, context);

    assert.match(inquiryContainer.innerHTML, /Taylor/);
    assert.match(detailContainer.innerHTML, /value="patient@example\.com" readonly/);
    assert.match(detailContainer.innerHTML, /value="Re: Appointment question" readonly/);
    assert.match(detailContainer.innerHTML, /id="inquiry-reply-message"/);
    const replyLink = detailContainer.innerHTML.match(/<a class="inquiry-gmail-fallback" href="([^"]+)"/);
    assert.ok(replyLink, 'legacy Gmail draft fallback remains available');
    assert.match(detailContainer.innerHTML, /Send email/);
    const gmailUrl = new URL(replyLink[1].replace(/&amp;/g, '&'));
    assert.equal(gmailUrl.origin + gmailUrl.pathname, 'https://mail.google.com/mail/u/0/');
    assert.equal(gmailUrl.searchParams.get('view'), 'cm');
    assert.equal(gmailUrl.searchParams.get('to'), 'patient@example.com');
    assert.equal(gmailUrl.searchParams.get('su'), 'Re: Appointment question');
});

test('inquiry replies without an email address remain disabled', () => {
    const inquiryContainer = { innerHTML: '' };
    const detailContainer = { innerHTML: '', addEventListener() {} };
    context.document.getElementById = id => ({
        'inquiry-list-container': inquiryContainer,
        'inquiry-detail-container': detailContainer
    })[id] || null;
    vm.runInContext(`
        appData.inquiries = [{
            id: 8,
            patient: 'Taylor',
            question: 'Can I book an appointment?',
            subject: 'Appointment question',
            status: 'Pending',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        selectedInquiryId = 8;
        renderInquiriesAndFeedback();
    `, context);

    assert.match(detailContainer.innerHTML, /<button type="submit"[^>]*disabled/);
    assert.doesNotMatch(detailContainer.innerHTML, /class="inquiry-gmail-fallback"/);
});

test('legacy Responded status remains unclassified instead of implying a reply or resolution', () => {
    vm.runInContext(`
        appData.inquiries = [{
            id: 'legacy-inquiry',
            status: 'Responded',
            responseStatus: 'unknown',
            resolutionStatus: 'unknown'
        }];
        inquirySearchTerm = '';
        inquiryListFilter = 'all';
    `, context);

    assert.equal(vm.runInContext('getFilteredInquiries().length', context), 1);
    vm.runInContext('inquiryListFilter = "pending"', context);
    assert.equal(vm.runInContext('getFilteredInquiries().length', context), 0);
    vm.runInContext('inquiryListFilter = "responded"', context);
    assert.equal(vm.runInContext('getFilteredInquiries().length', context), 0);
    assert.equal(vm.runInContext('appData.inquiries[0].status', context), 'Responded');
});

test('marking an inquiry resolved preserves string IDs and response status', async () => {
    let filteredId;
    let updatedFields;
    const inquiryContainer = { innerHTML: '' };
    const detailContainer = { innerHTML: '', addEventListener() {} };
    const inquiryCount = { textContent: '' };
    context.document.getElementById = id => ({
        'inquiry-list-container': inquiryContainer,
        'inquiry-detail-container': detailContainer,
        'inquiry-count': inquiryCount
    })[id] || null;
    context.db = {
        from(table) {
            assert.equal(table, 'inquiries');
            return {
                update(fields) {
                    updatedFields = fields;
                    return this;
                },
                eq(column, id) {
                    assert.equal(column, 'inquiry_id');
                    filteredId = id;
                    return this;
                },
                select() { return this; },
                maybeSingle() {
                    return Promise.resolve({
                        data: { inquiry_id: 'inquiry-uuid', resolution_status: 'resolved' },
                        error: null
                    });
                }
            };
        }
    };
    context.recordActivity = async () => null;

    vm.runInContext(`
        appData.inquiries = [{
            id: 'inquiry-uuid',
            patient: 'Taylor',
            status: 'Pending',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        selectedInquiryId = 'inquiry-uuid';
    `, context);
    await vm.runInContext('resolveInquiry("inquiry-uuid")', context);

    assert.equal(filteredId, 'inquiry-uuid');
    assert.deepEqual(JSON.parse(JSON.stringify(updatedFields)), { resolution_status: 'resolved' });
    assert.equal(vm.runInContext('appData.inquiries[0].status', context), 'Pending');
    assert.equal(vm.runInContext('appData.inquiries[0].resolutionStatus', context), 'resolved');
    assert.equal(vm.runInContext('appData.inquiries[0].responseStatus', context), 'pending');
    assert.match(detailContainer.innerHTML, /Resolved/);
    assert.match(detailContainer.innerHTML, /Pending reply/);
});

test('a zero-row inquiry update does not report the inquiry as resolved', async () => {
    context.db = {
        from() {
            return {
                update() { return this; },
                eq() { return this; },
                select() { return this; },
                maybeSingle() {
                    return Promise.resolve({ data: null, error: null });
                }
            };
        }
    };
    context.recordActivity = async () => null;
    context.console = { error() {} };

    vm.runInContext(`
        appData.inquiries = [{
            id: 'missing-inquiry',
            patient: 'Taylor',
            status: 'Pending',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
    `, context);
    await vm.runInContext('resolveInquiry("missing-inquiry")', context);

    assert.equal(vm.runInContext('appData.inquiries[0].status', context), 'Pending');
});

test('successful in-dashboard email reply updates response status but leaves resolution open', async () => {
    resetInquiryAttempts();
    let invokedBody;
    context.db = {
        functions: {
            invoke(name, options) {
                assert.equal(name, 'send-inquiry-response');
                invokedBody = options.body;
                return Promise.resolve({
                    data: { sent: true, sentAt: '2026-12-04T11:00:00.000Z' },
                    error: null
                });
            }
        }
    };
    context.document.getElementById = id => id === 'inquiry-reply-message'
        ? { value: 'Thank you for contacting our clinic.' }
        : null;
    context.fetchInquiryResponses = async () => [];
    context.recordActivity = async () => null;
    vm.runInContext(`
        appData.inquiries = [{
            id: 'inquiry-uuid',
            patient: 'Taylor',
            email: 'patient@example.com',
            status: 'Pending',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        inquirySending = false;
        inquiryComposerFeedback = null;
    `, context);

    await vm.runInContext('sendInquiryResponse("inquiry-uuid")', context);

    assert.equal(invokedBody.inquiryId, 'inquiry-uuid');
    assert.equal(invokedBody.message, 'Thank you for contacting our clinic.');
    assert.match(invokedBody.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    assert.equal(vm.runInContext('inquirySendAttempts.has("inquiry-uuid")', context), false);
    assert.deepEqual(JSON.parse(sessionStorage.getItem(inquiryAttemptsStorageKey)), []);
    assert.equal(vm.runInContext('appData.inquiries[0].responseStatus', context), 'responded');
    assert.equal(vm.runInContext('appData.inquiries[0].resolutionStatus', context), 'open');
});

test('pending email attempts persist across a page reload and are cleared on success', async () => {
    resetInquiryAttempts();
    let firstRequestId;
    let invocationCount = 0;
    context.db = {
        functions: {
            invoke(name, options) {
                assert.equal(name, 'send-inquiry-response');
                firstRequestId = options.body.requestId;
                invocationCount += 1;
                return Promise.resolve({ data: null, error: new Error('Connection interrupted.') });
            }
        }
    };
    context.document.getElementById = id => id === 'inquiry-reply-message'
        ? { value: 'Please call our clinic.' }
        : null;
    context.fetchInquiryResponses = async () => [];
    context.recordActivity = async () => null;
    context.console = { error() {} };
    vm.runInContext(`
        appData.inquiries = [{
            id: 'retry-inquiry',
            patient: 'Taylor',
            email: 'patient@example.com',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        inquirySending = false;
        inquirySendAttempts.delete('retry-inquiry');
    `, context);

    await vm.runInContext('sendInquiryResponse("retry-inquiry")', context);
    assert.equal(invocationCount, 1);
    const savedAttempts = JSON.parse(sessionStorage.getItem(inquiryAttemptsStorageKey));
    assert.deepEqual(savedAttempts, [{
        inquiryId: 'retry-inquiry',
        requestId: firstRequestId,
        message: 'Please call our clinic.'
    }]);
    assert.equal(JSON.stringify(savedAttempts).includes('patient@example.com'), false);

    const reloadedContext = createAppContext();
    assert.equal(
        vm.runInContext('inquirySendAttempts.get("retry-inquiry").requestId', reloadedContext),
        firstRequestId
    );
    reloadedContext.db = {
        functions: {
            invoke(name, options) {
                assert.equal(name, 'send-inquiry-response');
                assert.equal(options.body.requestId, firstRequestId);
                invocationCount += 1;
                return Promise.resolve({
                    data: { sent: true, sentAt: '2026-12-04T11:00:00.000Z' },
                    error: null
                });
            }
        }
    };
    reloadedContext.document.getElementById = id => id === 'inquiry-reply-message'
        ? { value: 'Please call our clinic.' }
        : null;
    reloadedContext.fetchInquiryResponses = async () => [];
    reloadedContext.recordActivity = async () => null;
    reloadedContext.console = { error() {} };
    vm.runInContext(`
        appData.inquiries = [{
            id: 'retry-inquiry',
            patient: 'Taylor',
            email: 'patient@example.com',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        inquirySending = false;
    `, reloadedContext);
    await vm.runInContext('sendInquiryResponse("retry-inquiry")', reloadedContext);

    assert.equal(invocationCount, 2);
    assert.equal(vm.runInContext('inquirySendAttempts.has("retry-inquiry")', reloadedContext), false);
    assert.deepEqual(JSON.parse(sessionStorage.getItem(inquiryAttemptsStorageKey)), []);
});

test('initial confirmed failure allows the first retry with a new request ID', async () => {
    resetInquiryAttempts();
    const requestIds = [];
    let sendCount = 0;
    const failedAttempt = new Error('Edge Function returned a non-2xx status code');
    failedAttempt.context = new Response(JSON.stringify({
        error: 'Gmail authorization failed. Contact an administrator.',
        attemptStatus: 'failed'
    }), { status: 502, headers: { 'Content-Type': 'application/json' } });
    context.db = {
        functions: {
            invoke(name, options) {
                assert.equal(name, 'send-inquiry-response');
                requestIds.push(options.body.requestId);
                sendCount += 1;
                return Promise.resolve(sendCount === 1
                    ? { data: null, error: failedAttempt }
                    : { data: { sent: true, sentAt: '2026-12-04T11:00:00.000Z' }, error: null });
            }
        }
    };
    context.document.getElementById = id => id === 'inquiry-reply-message'
        ? { value: 'Please call our clinic.' }
        : null;
    context.fetchInquiryResponses = async () => [];
    context.recordActivity = async () => null;
    context.console = { error() {} };
    vm.runInContext(`
        appData.inquiries = [{
            id: 'initial-failure',
            patient: 'Taylor',
            email: 'patient@example.com',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        inquirySending = false;
    `, context);

    await vm.runInContext('sendInquiryResponse("initial-failure")', context);
    assert.equal(sendCount, 1);
    assert.equal(vm.runInContext('inquirySendAttempts.has("initial-failure")', context), false);
    assert.deepEqual(JSON.parse(sessionStorage.getItem(inquiryAttemptsStorageKey)), []);
    assert.equal(
        vm.runInContext('inquiryDrafts.get("initial-failure")', context),
        'Please call our clinic.'
    );
    assert.equal(vm.runInContext('appData.inquiries[0].responseStatus', context), 'pending');
    assert.equal(vm.runInContext('appData.inquiries[0].resolutionStatus', context), 'open');

    await vm.runInContext('sendInquiryResponse("initial-failure")', context);
    assert.equal(sendCount, 2);
    assert.notEqual(requestIds[0], requestIds[1]);
});

test('HTTP 409 for an already-failed attempt allows a retry with a new request ID', async () => {
    resetInquiryAttempts();
    const requestIds = [];
    let sendCount = 0;
    const failedAttempt = new Error('Edge Function returned a non-2xx status code');
    failedAttempt.context = new Response(JSON.stringify({
        error: 'This reply attempt failed. Start a new send attempt to retry.',
        attemptStatus: 'failed'
    }), { status: 409, headers: { 'Content-Type': 'application/json' } });
    context.db = {
        functions: {
            invoke(name, options) {
                requestIds.push(options.body.requestId);
                sendCount += 1;
                return Promise.resolve(sendCount === 1
                    ? { data: null, error: failedAttempt }
                    : { data: { sent: true, sentAt: '2026-12-04T11:00:00.000Z' }, error: null });
            }
        }
    };
    context.document.getElementById = id => id === 'inquiry-reply-message'
        ? { value: 'Please call our clinic.' }
        : null;
    context.fetchInquiryResponses = async () => [];
    context.recordActivity = async () => null;
    context.console = { error() {} };
    vm.runInContext(`
        appData.inquiries = [{
            id: 'known-failure',
            patient: 'Taylor',
            email: 'patient@example.com',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        inquirySending = false;
        inquirySendAttempts.set('known-failure', {
            requestId: '00000000-0000-4000-8000-000000000001',
            message: 'Please call our clinic.'
        });
    `, context);

    await vm.runInContext('sendInquiryResponse("known-failure")', context);
    assert.equal(vm.runInContext('inquirySendAttempts.has("known-failure")', context), false);
    assert.deepEqual(JSON.parse(sessionStorage.getItem(inquiryAttemptsStorageKey)), []);
    await vm.runInContext('sendInquiryResponse("known-failure")', context);

    assert.notEqual(requestIds[0], requestIds[1]);
});

test('an arbitrary HTTP error does not clear the saved request ID', async () => {
    resetInquiryAttempts();
    const requestIds = [];
    let sendCount = 0;
    const serverError = new Error('Edge Function returned a non-2xx status code');
    serverError.context = new Response(JSON.stringify({
        error: 'An unexpected server error occurred.'
    }), { status: 502, headers: { 'Content-Type': 'application/json' } });
    context.db = {
        functions: {
            invoke(name, options) {
                requestIds.push(options.body.requestId);
                sendCount += 1;
                return Promise.resolve(sendCount === 1
                    ? { data: null, error: serverError }
                    : { data: { sent: true, sentAt: '2026-12-04T11:00:00.000Z' }, error: null });
            }
        }
    };
    context.document.getElementById = id => id === 'inquiry-reply-message'
        ? { value: 'Please call our clinic.' }
        : null;
    context.fetchInquiryResponses = async () => [];
    context.recordActivity = async () => null;
    context.console = { error() {} };
    vm.runInContext(`
        appData.inquiries = [{
            id: 'unclassified-error',
            patient: 'Taylor',
            email: 'patient@example.com',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        inquirySending = false;
    `, context);

    await vm.runInContext('sendInquiryResponse("unclassified-error")', context);
    assert.equal(vm.runInContext('inquirySendAttempts.has("unclassified-error")', context), true);

    await vm.runInContext('sendInquiryResponse("unclassified-error")', context);
    assert.equal(sendCount, 2);
    assert.equal(requestIds[0], requestIds[1]);
});

test('changed reply content starts a new send attempt with a new request ID', async () => {
    resetInquiryAttempts();
    let invokedBody;
    context.db = {
        functions: {
            invoke(name, options) {
                invokedBody = options.body;
                return Promise.resolve({
                    data: { sent: true, sentAt: '2026-12-04T11:00:00.000Z' },
                    error: null
                });
            }
        }
    };
    context.document.getElementById = id => id === 'inquiry-reply-message'
        ? { value: 'A changed reply.' }
        : null;
    context.fetchInquiryResponses = async () => [];
    context.recordActivity = async () => null;
    vm.runInContext(`
        appData.inquiries = [{
            id: 'changed-reply',
            patient: 'Taylor',
            email: 'patient@example.com',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        inquirySending = false;
        inquirySendAttempts.set('changed-reply', {
            requestId: '00000000-0000-4000-8000-000000000002',
            message: 'Original reply.'
        });
    `, context);

    await vm.runInContext('sendInquiryResponse("changed-reply")', context);

    assert.notEqual(invokedBody.requestId, '00000000-0000-4000-8000-000000000002');
    assert.equal(invokedBody.message, 'A changed reply.');
    assert.deepEqual(JSON.parse(sessionStorage.getItem(inquiryAttemptsStorageKey)), []);
});

test('failed email send preserves the reply draft and does not change response status', async () => {
    resetInquiryAttempts();
    context.db = {
        functions: {
            invoke() {
                return Promise.resolve({ data: null, error: new Error('Gmail is unavailable.') });
            }
        }
    };
    context.document.getElementById = id => id === 'inquiry-reply-message'
        ? { value: 'Please call our clinic.' }
        : null;
    context.console = { error() {} };
    vm.runInContext(`
        appData.inquiries = [{
            id: 'failed-inquiry',
            patient: 'Taylor',
            email: 'patient@example.com',
            status: 'Pending',
            responseStatus: 'pending',
            resolutionStatus: 'open'
        }];
        inquirySending = false;
    `, context);

    await vm.runInContext('sendInquiryResponse("failed-inquiry")', context);

    assert.equal(vm.runInContext('inquiryDrafts.get("failed-inquiry")', context), 'Please call our clinic.');
    assert.equal(vm.runInContext('appData.inquiries[0].responseStatus', context), 'pending');
    assert.equal(vm.runInContext('appData.inquiries[0].resolutionStatus', context), 'open');
    assert.equal(
        JSON.parse(sessionStorage.getItem(inquiryAttemptsStorageKey))[0].requestId,
        vm.runInContext('inquirySendAttempts.get("failed-inquiry").requestId', context)
    );
});

test('invalid or unavailable session storage does not prevent app initialization', () => {
    const invalidStorage = {
        getItem() { return '{invalid json'; },
        setItem() { throw new Error('Storage unavailable'); },
        removeItem() {},
        clear() {}
    };
    assert.doesNotThrow(() => createAppContext(invalidStorage));

    const unavailableStorage = {
        getItem() { throw new Error('Storage unavailable'); },
        setItem() { throw new Error('Storage unavailable'); }
    };
    assert.doesNotThrow(() => createAppContext(unavailableStorage));
});
