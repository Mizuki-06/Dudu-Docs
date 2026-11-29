const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const appSource = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const context = vm.createContext({
    window: { addEventListener() {} },
    document: {}
});
vm.runInContext(appSource, context);

const appointmentRules = vm.runInContext(`({
    normalizeAppointmentStatus,
    isAppointmentPast,
    isAppointmentTimeElapsed,
    isAppointmentLocked,
    timeRangeOverlaps
})`, context);

test('normalizes review and no-show outcomes consistently', () => {
    assert.equal(appointmentRules.normalizeAppointmentStatus('needs_review'), 'Needs Review');
    assert.equal(appointmentRules.normalizeAppointmentStatus('NO SHOW'), 'No-show');
    assert.equal(appointmentRules.normalizeAppointmentStatus('no_show'), 'No-show');
    assert.equal(appointmentRules.normalizeAppointmentStatus('done'), 'Completed');
});

test('locks past and terminal appointments but leaves upcoming appointments editable', () => {
    const today = '2026-11-30';
    assert.equal(appointmentRules.isAppointmentPast({ date: '2026-11-29' }, today), true);
    assert.equal(appointmentRules.isAppointmentPast({ date: today }, today), false);
    assert.equal(appointmentRules.isAppointmentLocked({ date: '2026-11-29', status: 'Confirmed' }, today), true);
    assert.equal(appointmentRules.isAppointmentLocked({ date: today, status: 'Confirmed' }, today), false);
    assert.equal(appointmentRules.isAppointmentLocked({ date: '2026-12-01', status: 'Completed' }, today), true);
    assert.equal(appointmentRules.isAppointmentLocked({ date: today, status: 'No-show' }, today), true);
});

test('detects overlapping times while allowing adjacent appointments', () => {
    assert.equal(appointmentRules.timeRangeOverlaps('10:00 AM - 11:00 AM', '10:30 AM - 11:30 AM'), true);
    assert.equal(appointmentRules.timeRangeOverlaps('10:00 AM - 11:00 AM', '11:00 AM - 12:00 PM'), false);
    assert.equal(appointmentRules.timeRangeOverlaps('10:00 AM - 11:00 AM', '02:00 PM - 03:00 PM'), false);
});

test('allows completion only after a same-day appointment end time', () => {
    const appointment = { date: '2026-11-30', time: '10:00 AM - 11:00 AM' };
    assert.equal(appointmentRules.isAppointmentTimeElapsed(appointment, new Date(2026, 10, 30, 10, 59)), false);
    assert.equal(appointmentRules.isAppointmentTimeElapsed(appointment, new Date(2026, 10, 30, 11, 0)), true);
    assert.equal(appointmentRules.isAppointmentTimeElapsed({ ...appointment, date: '2026-12-01' }, new Date(2026, 10, 30, 11, 0)), false);
});
