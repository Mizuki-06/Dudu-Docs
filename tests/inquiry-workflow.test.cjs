const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const context = vm.createContext({
    window: { addEventListener() {}, open() {} },
    document: { getElementById() { return null; } },
    prompt() { return 'Thank you for reaching out.'; },
    URLSearchParams
});
vm.runInContext(appSource, context);

test('inquiry reply links open a Gmail compose draft for the patient', () => {
    const inquiryContainer = { innerHTML: '' };
    context.document.getElementById = id => id === 'inquiry-list-container' ? inquiryContainer : null;

    vm.runInContext(`
        appData.inquiries = [{
            id: 7,
            patient: 'Taylor',
            email: 'patient@example.com',
            question: 'Can I book an appointment?',
            subject: 'Appointment question',
            status: 'Pending'
        }];
        renderInquiriesAndFeedback();
    `, context);

    const replyLink = inquiryContainer.innerHTML.match(/<a href="([^"]+)"/);
    assert.ok(replyLink, 'inquiry reply should be a direct link');
    assert.match(inquiryContainer.innerHTML, /target="_blank" rel="noopener noreferrer"/);
    const gmailUrl = new URL(replyLink[1].replace(/&amp;/g, '&'));
    assert.equal(gmailUrl.origin + gmailUrl.pathname, 'https://mail.google.com/mail/u/0/');
    assert.equal(gmailUrl.searchParams.get('view'), 'cm');
    assert.equal(gmailUrl.searchParams.get('to'), 'patient@example.com');
    assert.equal(gmailUrl.searchParams.get('su'), 'Re: Appointment question');
});

test('inquiry replies without an email address remain disabled', () => {
    const inquiryContainer = { innerHTML: '' };
    context.document.getElementById = id => id === 'inquiry-list-container' ? inquiryContainer : null;
    vm.runInContext(`
        appData.inquiries = [{
            id: 8,
            patient: 'Taylor',
            question: 'Can I book an appointment?',
            subject: 'Appointment question',
            status: 'Pending'
        }];
        renderInquiriesAndFeedback();
    `, context);

    assert.match(inquiryContainer.innerHTML, /<button type="button" disabled[^>]*>Reply via Gmail<\/button>/);
    assert.doesNotMatch(inquiryContainer.innerHTML, /<a href="https:\/\/mail\.google\.com/);
});

test('marking an inquiry resolved preserves string IDs and confirms the database update', async () => {
    let filteredId;
    context.db = {
        from(table) {
            assert.equal(table, 'inquiries');
            return {
                update() { return this; },
                eq(column, id) {
                    assert.equal(column, 'inquiry_id');
                    filteredId = id;
                    return this;
                },
                select() { return this; },
                maybeSingle() {
                    return Promise.resolve({
                        data: { inquiry_id: 'inquiry-uuid', status: 'Responded' },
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
            status: 'Pending'
        }];
    `, context);
    await vm.runInContext('resolveInquiry("inquiry-uuid")', context);

    assert.equal(filteredId, 'inquiry-uuid');
    assert.equal(vm.runInContext('appData.inquiries[0].status', context), 'Responded');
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
            status: 'Pending'
        }];
    `, context);
    await vm.runInContext('resolveInquiry("missing-inquiry")', context);

    assert.equal(vm.runInContext('appData.inquiries[0].status', context), 'Pending');
});
