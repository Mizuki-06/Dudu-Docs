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

const staffDirectoryRules = vm.runInContext(`({
    getInitials,
    renderAvailabilitySummary,
    renderStaffDirectory,
    showStaffSchedule,
    openStaffScheduleEditor
})`, context);

const reportRules = vm.runInContext(`({
    getReportDateKey,
    getReportDateRangeForPreset,
    getReportAppointments,
    getReportAppointmentHref,
    getUniquePatientRecordCount,
    getActiveDoctorCount,
    getMonthlyPatientTraffic,
    getPendingAppointmentCount,
    getAppointmentsNeedingOutcomeCount
})`, context);
const appointmentViewRules = vm.runInContext(`({
    getFilteredAppointments,
    initializeAppointmentReportFilter
})`, context);

test('report date ranges include the full local day, week, month, and year', () => {
    const referenceDate = new Date(2026, 1, 1);
    assert.deepEqual(
        JSON.parse(JSON.stringify(reportRules.getReportDateRangeForPreset('today', referenceDate))),
        { from: '2026-02-01', to: '2026-02-01' }
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(reportRules.getReportDateRangeForPreset('this_week', referenceDate))),
        { from: '2026-01-26', to: '2026-02-01' }
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(reportRules.getReportDateRangeForPreset('this_month', referenceDate))),
        { from: '2026-02-01', to: '2026-02-28' }
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(reportRules.getReportDateRangeForPreset('this_year', referenceDate))),
        { from: '2026-01-01', to: '2026-12-31' }
    );
    assert.equal(reportRules.getReportDateRangeForPreset('custom', referenceDate, '2026-03-02', '2026-03-01'), null);
    assert.equal(reportRules.getReportDateRangeForPreset('custom', referenceDate, '2026-02-30', '2026-03-01'), null);
});

test('report metrics use inclusive appointment dates, unique patient IDs, and active doctors', () => {
    vm.runInContext(`
        activeReportDateRange = { from: '2026-02-01', to: '2026-02-28' };
        reportDateRangeError = '';
    `, context);
    const inRangeAppointments = reportRules.getReportAppointments([
        { date: '2026-02-01', status: 'Completed' },
        { date: '2026-02-28', status: 'Needs Review' },
        { date: '2026-03-01', status: 'Cancelled' }
    ]);

    assert.equal(inRangeAppointments.length, 2);
    assert.equal(reportRules.getPendingAppointmentCount(inRangeAppointments), 1);
    assert.equal(reportRules.getAppointmentsNeedingOutcomeCount(inRangeAppointments), 1);
    assert.equal(reportRules.getUniquePatientRecordCount([{ id: 1 }, { id: '1' }, { id: 2 }, {}]), 2);
    assert.equal(reportRules.getActiveDoctorCount([
        { status: 'active' },
        { status: 'inactive' },
        { status: 'Active' }
    ]), 2);
});

test('report appointment links apply the selected range and matching status in Appointments', () => {
    context.URLSearchParams = URLSearchParams;
    context.document.getElementById = () => null;
    vm.runInContext(`
        activeReportDateRange = { from: '2026-02-01', to: '2026-02-28' };
        reportDateRangeError = '';
        appData.appointments = [
            { id: 1, date: '2026-02-01', status: 'Confirmed' },
            { id: 2, date: '2026-02-28', status: 'Needs Review' },
            { id: 3, date: '2026-02-15', status: 'Completed' },
            { id: 4, date: '2026-03-01', status: 'Confirmed' }
        ];
    `, context);

    const pendingHref = reportRules.getReportAppointmentHref('pending');
    assert.equal(
        pendingHref,
        'appointments.html?report_status=pending&from=2026-02-01&to=2026-02-28'
    );
    context.window.location = {
        search: new URL(pendingHref, 'http://localhost/').search
    };
    appointmentViewRules.initializeAppointmentReportFilter();
    assert.equal(
        reportRules.getReportAppointmentHref('needs-outcome'),
        'appointments.html?report_status=needs-outcome&from=2026-02-01&to=2026-02-28'
    );
    assert.deepEqual(
        JSON.parse(JSON.stringify(appointmentViewRules.getFilteredAppointments().map(appointment => appointment.id))),
        [1, 2]
    );

    const outcomeHref = reportRules.getReportAppointmentHref('needs-outcome');
    context.window.location = {
        search: new URL(outcomeHref, 'http://localhost/').search
    };
    appointmentViewRules.initializeAppointmentReportFilter();
    assert.deepEqual(
        JSON.parse(JSON.stringify(appointmentViewRules.getFilteredAppointments().map(appointment => appointment.id))),
        [2]
    );
});

test('monthly patient traffic counts distinct linked patients and omits unlinked records', () => {
    const months = reportRules.getMonthlyPatientTraffic([
        { date: '2026-02-02', patient_id: 7 },
        { date: '2026-02-20', patient_id: '7' },
        { date: '2026-03-01', patient_id: 8 },
        { date: '2026-03-02', patient_id: null },
        { date: '2026-04-01', patient_id: 9 }
    ], { from: '2026-02-10', to: '2026-03-31' });

    assert.deepEqual(JSON.parse(JSON.stringify(months)).map(month => month.patients), [1, 1]);
});

test('reuses the profile initials rule for staff and practitioner cards', () => {
    assert.equal(staffDirectoryRules.getInitials('Admin'), 'A');
    assert.equal(staffDirectoryRules.getInitials('Dr. Kenneth Sibayan'), 'DK');
    assert.equal(staffDirectoryRules.getInitials(''), '');
});

test('availability summaries group matching weekdays without merging schedule types', () => {
    const summary = staffDirectoryRules.renderAvailabilitySummary([
        { day_of_week: 'Monday', start_time: '10:00:00', end_time: '12:00:00', schedule_type: 'regular' },
        { day_of_week: 'Tuesday', start_time: '10:00:00', end_time: '12:00:00', schedule_type: 'regular' },
        { day_of_week: 'Tuesday', start_time: '14:00:00', end_time: '15:00:00', schedule_type: 'on_call' },
        { day_of_week: null, start_time: '14:00:00', end_time: '17:00:00', schedule_type: 'by_appointment' }
    ], ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']);

    assert.match(summary, /Monday – Tuesday/);
    assert.match(summary, /10:00 AM - 12:00 PM/);
    assert.match(summary, /On Call/);
    assert.match(summary, /By appointment/);
    assert.match(summary, /02:00 PM - 05:00 PM/);
    assert.equal((summary.match(/class="staff-availability-group"/g) || []).length, 3);
});

test('staff directory search and role/status filters apply to rendered records', () => {
    const elements = {
        'staff-grid-container': { innerHTML: '' },
        'staff-search-input': { value: '' }
    };
    context.document.getElementById = id => elements[id] || null;
    vm.runInContext(`
        appData.staffDirectory = [
            { staff_id: 1, name: 'Dr. Mark Gabuco', specialty: 'Pediatrics', role: 'doctor', status: 'active' },
            { staff_id: 2, name: 'Myleen Manzano', specialty: '', role: 'clinic_staff', status: 'inactive' }
        ];
        appData.staffAvailability = [];
        appData.staffAvailabilityError = '';
        appData.staffDirectoryError = '';
        appData.doctorsError = '';
        currentUserRole = 'admin';
        staffDirectoryFilters = { role: 'doctors', status: 'active' };
        renderStaffDirectory();
    `, context);

    assert.match(elements['staff-grid-container'].innerHTML, /Dr\. Mark Gabuco/);
    assert.doesNotMatch(elements['staff-grid-container'].innerHTML, /Myleen Manzano/);
    assert.match(elements['staff-grid-container'].innerHTML, /data-edit-staff-profile="1"/);
    assert.doesNotMatch(elements['staff-grid-container'].innerHTML, /data-edit-schedule=/);

    elements['staff-search-input'].value = 'Myleen';
    vm.runInContext(`
        staffDirectoryFilters = { role: 'all', status: 'inactive' };
        renderStaffDirectory();
    `, context);
    assert.match(elements['staff-grid-container'].innerHTML, /Myleen Manzano/);
    assert.doesNotMatch(elements['staff-grid-container'].innerHTML, /Dr\. Mark Gabuco/);
});

test('full schedule view groups every record by weekday and retains schedule types', () => {
    const elements = {
        'staff-schedule-dialog': { hidden: true, setAttribute() {} },
        'staff-schedule-title': { textContent: '' },
        'staff-schedule-content': { innerHTML: '' },
        'staff-schedule-edit': { hidden: true, dataset: {} },
        'staff-schedule-close': { focus() {} }
    };
    context.document.getElementById = id => elements[id] || null;
    context.document.activeElement = { focus() {} };
    vm.runInContext(`
        currentUserRole = 'admin';
        appData.staffDirectory = [{ staff_id: 7, name: 'Dr. Marj Sibayan', role: 'doctor' }];
        appData.staffAvailability = [
            { staff_id: 7, day_of_week: 'Tuesday', start_time: '15:00:00', end_time: '17:00:00', schedule_type: 'on_call' },
            { staff_id: 7, day_of_week: 'Monday', start_time: '10:00:00', end_time: '12:00:00', schedule_type: 'regular' },
            { staff_id: 7, day_of_week: null, start_time: '14:00:00', end_time: '17:00:00', schedule_type: 'by_appointment' }
        ];
        appData.staffAvailabilityError = '';
        showStaffSchedule(7);
    `, context);

    const schedule = elements['staff-schedule-content'].innerHTML;
    assert.ok(schedule.indexOf('Monday') < schedule.indexOf('Tuesday'));
    assert.match(schedule, /By appointment/);
    assert.match(schedule, /Regular/);
    assert.match(schedule, /On Call/);
    assert.match(schedule, /03:00 PM - 05:00 PM/);
    assert.equal(elements['staff-schedule-edit'].hidden, false);
    assert.equal(elements['staff-schedule-edit'].dataset.staffId, '7');
});

test('schedule Edit opens the in-page editor instead of navigating to Settings', () => {
    const elements = {
        'staff-schedule-editor': { hidden: true, setAttribute() {} },
        'staff-schedule-editor-title': { textContent: '' },
        'staff-schedule-editor-form': { hidden: true },
        'staff-schedule-editor-message': { textContent: '', hidden: true },
        'staff-schedule-editor-form-error': { textContent: '', hidden: true },
        'staff-schedule-editor-list': { innerHTML: '' },
        'staff-schedule-editor-close': { focus() {} }
    };
    context.document.getElementById = id => elements[id] || null;
    context.document.activeElement = { focus() {} };
    context.window.location = { href: 'staff.html' };
    vm.runInContext(`
        currentUserRole = 'admin';
        appData.staffDirectory = [{ staff_id: 4, name: 'Dr. Marj SJ. Sibayan', role: 'doctor' }];
        appData.staffAvailability = [
            { availability_id: 44, staff_id: 4, day_of_week: null, start_time: '14:00:00', end_time: '17:00:00', schedule_type: 'by_appointment' }
        ];
        appData.staffAvailabilityError = '';
        openStaffScheduleEditor(4);
    `, context);

    assert.equal(elements['staff-schedule-editor'].hidden, false);
    assert.equal(elements['staff-schedule-editor-title'].textContent, 'Edit Dr. Marj SJ. Sibayan schedule');
    assert.match(elements['staff-schedule-editor-list'].innerHTML, /data-edit-availability="44"/);
    assert.equal(context.window.location.href, 'staff.html');
});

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
