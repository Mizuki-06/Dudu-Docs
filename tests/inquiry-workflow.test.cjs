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

test('inquiry replies open a Gmail draft addressed to the patient', () => {
    let openedWindow;
    context.window.open = () => {
        openedWindow = { location: { href: '' }, close() {} };
        return openedWindow;
    };

    vm.runInContext(`
        appData.inquiries = [{
            id: 7,
            patient: 'Taylor',
            email: 'patient@example.com',
            question: 'Can I book an appointment?',
            subject: 'Appointment question',
            status: 'Pending'
        }];
        replyToInquiry(7);
    `, context);

    const gmailUrl = new URL(openedWindow.location.href);
    assert.equal(gmailUrl.origin + gmailUrl.pathname, 'https://mail.google.com/mail/');
    assert.equal(gmailUrl.searchParams.get('view'), 'cm');
    assert.equal(gmailUrl.searchParams.get('to'), 'patient@example.com');
    assert.equal(gmailUrl.searchParams.get('su'), 'Re: Appointment question');
    assert.equal(gmailUrl.searchParams.get('body'), 'Thank you for reaching out.');
    assert.equal(vm.runInContext('appData.inquiries[0].status', context), 'Pending');
});
