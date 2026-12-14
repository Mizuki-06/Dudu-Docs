// --- 1. GLOBAL STATE INITIALIZATION ---
let appData = {
    doctors: [],
    staffDirectory: [],
    staffAvailability: [],
    patients: [],
    appointments: [],
    appointmentsTotal: 0,
    inquiries: [],
    inquiryResponses: [],
    inquiryResponsesError: '',
    activities: [],
    patientsError: '',
    appointmentsError: '',
    doctorsError: '',
    staffDirectoryError: '',
    staffAvailabilityError: '',
    patientsLoading: false,
    appointmentsLoading: false
};
let activeReportDateRange = null;
let reportDateRangeError = '';
let appointmentReportFilter = null;
let staffDirectoryFilters = { role: 'all', status: 'all' };
let currentUserRole = '';
let currentAuthUser = null;
let currentStaff = null;
let pastAppointmentReviewTimer = null;
let pastAppointmentReviewListenersInitialized = false;
let pastAppointmentReviewInProgress = false;
let lastAppointmentDetailsTrigger = null;
let selectedInquiryId = null;
let inquirySearchTerm = '';
let inquiryListFilter = 'all';
let inquiryControlsInitialized = false;
let inquirySending = false;
const inquiryDrafts = new Map();
const inquirySendAttempts = new Map();
const INQUIRY_SEND_ATTEMPTS_STORAGE_KEY = 'babydududocs_inquiry_send_attempts';
let inquiryComposerFeedback = null;
const APP_SETTINGS_STORAGE_KEY = 'babydududocs_settings';
const SESSION_TIMEOUT_DEFAULT_MINUTES = 10;
const SESSION_TIMEOUT_OPTIONS = [5, 10, 15, 30];

function persistInquirySendAttempts() {
    try {
        const attempts = Array.from(inquirySendAttempts, ([inquiryId, attempt]) => ({
            inquiryId,
            requestId: attempt.requestId,
            message: attempt.message
        }));
        window.sessionStorage.setItem(
            INQUIRY_SEND_ATTEMPTS_STORAGE_KEY,
            JSON.stringify(attempts)
        );
    } catch (error) {
        console.error('Could not save pending inquiry email attempts:', error);
    }
}

function restoreInquirySendAttempts() {
    try {
        const savedAttempts = window.sessionStorage.getItem(
            INQUIRY_SEND_ATTEMPTS_STORAGE_KEY
        );
        if (!savedAttempts) return;

        const attempts = JSON.parse(savedAttempts);
        if (!Array.isArray(attempts)) return;

        attempts.forEach(attempt => {
            if (
                attempt &&
                typeof attempt.inquiryId === 'string' &&
                attempt.inquiryId &&
                typeof attempt.requestId === 'string' &&
                attempt.requestId &&
                typeof attempt.message === 'string' &&
                attempt.message
            ) {
                inquirySendAttempts.set(attempt.inquiryId, {
                    requestId: attempt.requestId,
                    message: attempt.message
                });
            }
        });
    } catch (error) {
        console.error('Could not restore pending inquiry email attempts:', error);
    }
}

restoreInquirySendAttempts();

function getSessionActivityStorageKey(userId) {
    return `babydududocs_last_activity_${userId}`;
}

function getSessionTimeoutStorageKey(userId) {
    return `babydududocs_session_timeout_${userId}`;
}

function clearSensitiveApplicationData(userId = currentAuthUser?.id) {
    localStorage.removeItem('babydududocs_current_user');
    if (userId) {
        localStorage.removeItem(getSessionActivityStorageKey(userId));
        localStorage.removeItem(getSessionTimeoutStorageKey(userId));
    }
    sessionStorage.clear();
    appData.patients = [];
    appData.appointments = [];
    appData.inquiries = [];
    appData.inquiryResponses = [];
    appData.activities = [];
    inquiryDrafts.clear();
    inquirySendAttempts.clear();
}

function getSessionTimeoutMinutes(userId) {
    try {
        const saved = JSON.parse(
            localStorage.getItem(APP_SETTINGS_STORAGE_KEY) || 'null'
        );
        if (
            !saved ||
            (saved.profileUserId && saved.profileUserId !== userId)
        ) {
            return SESSION_TIMEOUT_DEFAULT_MINUTES;
        }

        const minutes = Number(saved.sessionTimeoutMinutes);
        return SESSION_TIMEOUT_OPTIONS.includes(minutes)
            ? minutes
            : SESSION_TIMEOUT_DEFAULT_MINUTES;
    } catch (error) {
        console.error('Could not read the session timeout preference:', error);
        return SESSION_TIMEOUT_DEFAULT_MINUTES;
    }
}

function initializeSessionTimeout(userId) {
    if (!userId) return;

    const activityKey = getSessionActivityStorageKey(userId);
    const timeoutKey = getSessionTimeoutStorageKey(userId);
    let lastActivityAt = 0;
    let lastActivityWriteAt = 0;
    let signingOutForTimeout = false;

    function readLastActivity() {
        try {
            const stored = Number(localStorage.getItem(activityKey));
            if (Number.isFinite(stored) && stored > 0) {
                lastActivityAt = Math.max(lastActivityAt, stored);
                return lastActivityAt;
            }

            lastActivityAt = Date.now();
            localStorage.setItem(activityKey, String(lastActivityAt));
        } catch (error) {
            console.error('Could not read the last activity time:', error);
            if (!lastActivityAt) lastActivityAt = Date.now();
        }
        return lastActivityAt;
    }

    function recordActivity(event) {
        const now = Date.now();
        lastActivityAt = now;
        const throttleMs = event.type === 'mousemove' ? 5000 : 1000;
        if (now - lastActivityWriteAt < throttleMs) return;

        try {
            localStorage.setItem(activityKey, String(now));
            lastActivityWriteAt = now;
        } catch (error) {
            console.error('Could not save the last activity time:', error);
        }
    }

    async function expireSession() {
        if (signingOutForTimeout) return;
        signingOutForTimeout = true;

        try {
            const { error } = await db.auth.signOut({ scope: 'local' });
            if (error) throw error;

            clearSensitiveApplicationData(userId);
            localStorage.setItem(timeoutKey, String(Date.now()));
            window.location.replace('index.html');
        } catch (error) {
            signingOutForTimeout = false;
            console.error('Could not end the idle session:', error);
            showToast(
                error.message
                    ? `Session timed out, but sign-out failed: ${error.message}`
                    : 'Session timed out, but sign-out failed. Please log out manually.'
            );
        }
    }

    function checkSessionTimeout() {
        if (signingOutForTimeout) return;

        const timeoutMs = getSessionTimeoutMinutes(userId) * 60 * 1000;
        if (Date.now() - readLastActivity() >= timeoutMs) {
            expireSession();
        }
    }

    localStorage.removeItem(timeoutKey);
    readLastActivity();

    ['pointerdown', 'keydown', 'touchstart', 'scroll', 'mousemove'].forEach(eventName => {
        window.addEventListener(eventName, recordActivity, { passive: true });
    });
    document.addEventListener('visibilitychange', checkSessionTimeout);
    window.addEventListener('storage', event => {
        if (event.key === timeoutKey && event.newValue) {
            window.location.replace('index.html');
        } else if (event.key === APP_SETTINGS_STORAGE_KEY) {
            checkSessionTimeout();
        } else if (event.key === activityKey) {
            checkSessionTimeout();
        }
    });

    window.setInterval(checkSessionTimeout, 15000);
}

let staffAuthorizationCheckInProgress = false;

async function checkCurrentStaffAuthorization() {
    if (
        staffAuthorizationCheckInProgress ||
        !currentAuthUser?.id ||
        document.body.dataset.page === 'change-password'
    ) return;
    staffAuthorizationCheckInProgress = true;

    try {
        const { data: staff, error: staffError } = await db
            .from('staff')
            .select('staff_id, status, must_change_password')
            .eq('auth_user_id', currentAuthUser.id)
            .maybeSingle();
        if (staffError) throw staffError;

        if (!staff || String(staff.status || '').toLowerCase() !== 'active') {
            await db.auth.signOut({ scope: 'local' });
            clearSensitiveApplicationData(currentAuthUser.id);
            window.location.replace('index.html?account=inactive');
            return;
        }
        if (staff.must_change_password === true) {
            clearSensitiveApplicationData(currentAuthUser.id);
            window.location.replace('change-password.html');
            return;
        }

        const { data: context, error: contextError } =
            await db.rpc('current_authenticated_staff_context');
        if (contextError) throw contextError;
        if (!Array.isArray(context) || !context.some(
            item => String(item.staff_id) === String(staff.staff_id)
        )) {
            await db.auth.signOut({ scope: 'local' });
            clearSensitiveApplicationData(currentAuthUser.id);
            window.location.replace('index.html?session=refresh');
        }
    } catch (error) {
        console.error('Could not refresh the staff authorization context:', error);
    } finally {
        staffAuthorizationCheckInProgress = false;
    }
}

function initializeStaffAuthorizationMonitor() {
    if (document.body.dataset.page === 'change-password') return;
    window.setInterval(checkCurrentStaffAuthorization, 30000);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkCurrentStaffAuthorization();
    });
}

const NAVIGATION_ROLE_PERMISSIONS = Object.freeze({
    dashboard: ['admin', 'clinic_staff', 'doctor'],
    patients: ['admin', 'clinic_staff', 'doctor'],
    appointments: ['admin', 'clinic_staff', 'doctor'],
    inquiries: ['admin', 'clinic_staff'],
    staff: ['admin', 'clinic_staff'],
    reports: ['admin'],
    'system-settings': ['admin'],
    'my-profile': ['admin', 'clinic_staff', 'doctor']
});

function getCurrentUserProfile() {
    try {
        const user = JSON.parse(
            localStorage.getItem('babydududocs_current_user') || 'null'
        );
        if (!user || typeof user !== 'object') return null;

        const savedSettings = JSON.parse(
            localStorage.getItem('babydududocs_settings') || 'null'
        );
        const matchingSettings =
            savedSettings && savedSettings.profileUserId === user.id
                ? savedSettings
                : null;
        const roleKey = String(user.role || '').trim().toLowerCase();
        const roleLabels = {
            admin: 'Admin',
            clinic_staff: 'Clinic Staff',
            doctor: 'Doctor'
        };

        return {
            name: matchingSettings?.name || user.fullName || user.name || user.email || 'Clinic Staff',
            roleKey,
            role: roleLabels[roleKey] || 'Clinic Staff',
            avatarUrl: matchingSettings?.profilePhoto || user.avatarUrl || ''
        };
    } catch (error) {
        console.error('Could not load the signed-in profile:', error);
        return null;
    }
}

function renderCurrentUserProfile() {
    const profile = getCurrentUserProfile();
    if (!profile) return;

    document.querySelectorAll(
        '#current-user-name, #settings-header-name, #dashboard-welcome-name'
    )
        .forEach(element => {
            element.textContent = profile.name;
        });
    document.querySelectorAll('#current-user-role, #settings-header-role')
        .forEach(element => {
            element.textContent = profile.role;
        });

    document.querySelectorAll('#current-user-avatar, #settings-header-avatar')
        .forEach(element => {
            element.replaceChildren();
            if (profile.avatarUrl) {
                const image = document.createElement('img');
                image.src = profile.avatarUrl;
                image.alt = 'Profile photo';
                image.className = 'w-full h-full object-cover';
                element.appendChild(image);
            } else {
                element.textContent = getInitials(profile.name);
            }
        });
}

function getInitials(name) {
    return String(name || '')
        .split(/\s+/)
        .filter(Boolean)
        .slice(0, 2)
        .map(part => part.charAt(0).toUpperCase())
        .join('');
}

function canManagePatients() {
    return currentUserRole === 'admin' || currentUserRole === 'clinic_staff';
}

async function initializeAuthenticatedUser() {
    currentAuthUser = null;
    currentStaff = null;
    currentUserRole = '';

    const { data, error } = await db.auth.getUser();
    if (error) {
        if (error.name === 'AuthSessionMissingError') throw error;
        throw new Error(`Could not verify your session: ${error.message}`);
    }
    const user = data?.user;
    if (!user) throw new Error('You are not signed in. Please sign in again.');

    const { data: assurance, error: assuranceError } =
        await db.auth.mfa.getAuthenticatorAssuranceLevel();
    if (assuranceError) {
        throw new Error(`Could not verify your sign-in security level: ${assuranceError.message}`);
    }
    if (
        assurance.nextLevel === 'aal2' &&
        assurance.currentLevel !== 'aal2'
    ) {
        window.location.replace('index.html?mfa=required');
        throw new Error('Two-factor verification is required to continue.');
    }

    const { data: staff, error: staffError } = await db
        .from('staff')
        .select('staff_id, full_name, role, status, must_change_password, password_changed_at')
        .eq('auth_user_id', user.id)
        .maybeSingle();
    if (staffError) {
        console.error('Staff lookup error:', staffError);
        throw new Error('Could not verify your clinic staff record.');
    }
    if (!staff) throw new Error('No clinic staff record is linked to this account.');

    const role = String(staff.role || '').trim().toLowerCase();
    const status = String(staff.status || '').trim().toLowerCase();
    if (status !== 'active') {
        try {
            await db.auth.signOut({ scope: 'local' });
        } catch (signOutError) {
            console.error('Could not clear the inactive account session:', signOutError);
        }
        clearSensitiveApplicationData(user.id);
        window.location.replace('index.html?account=inactive');
        throw new Error('Your clinic account is inactive. Contact the administrator.');
    }
    if (!['admin', 'clinic_staff', 'doctor'].includes(role)) {
        throw new Error('Your clinic account has an unsupported role.');
    }

    const page = document.body.dataset.page;
    const requiresPasswordChange = staff.must_change_password === true;
    if (requiresPasswordChange && page !== 'change-password') {
        localStorage.removeItem('babydududocs_current_user');
        window.location.replace('change-password.html');
        throw new Error('A password change is required before accessing the clinic portal.');
    }
    if (!requiresPasswordChange) {
        const { data: staffContext, error: contextError } =
            await db.rpc('current_authenticated_staff_context');
        if (contextError) {
            throw new Error(`Could not verify your clinic access: ${contextError.message}`);
        }
        if (!Array.isArray(staffContext) || !staffContext.some(
            context => String(context.staff_id) === String(staff.staff_id)
        )) {
            try {
                await db.auth.signOut({ scope: 'local' });
            } catch (signOutError) {
                console.error('Could not clear the stale clinic session:', signOutError);
            }
            clearSensitiveApplicationData(user.id);
            window.location.replace('index.html?session=refresh');
            throw new Error('Your session is no longer valid. Sign in again.');
        }
        if (page === 'change-password') {
            window.location.replace('index.html');
            throw new Error('This account no longer requires a password change.');
        }
    }

    currentAuthUser = user;
    currentStaff = staff;
    currentUserRole = role;
    applyNavigationPermissions(role);
}

function getPasswordRequirementState(password) {
    return {
        length: password.length >= 12 && password.length <= 128,
        lower: /[a-z]/.test(password),
        upper: /[A-Z]/.test(password),
        number: /\d/.test(password)
    };
}

function initializePasswordChangePage() {
    const form = document.getElementById('password-change-form');
    const currentPassword = document.getElementById('password-change-current');
    const currentPasswordField = document.getElementById('password-change-current-field');
    const newPassword = document.getElementById('password-change-new');
    const confirmPassword = document.getElementById('password-change-confirm');
    const message = document.getElementById('password-change-message');
    const submit = document.getElementById('password-change-submit');
    if (!form || !currentPassword || !currentPasswordField || !newPassword || !confirmPassword || !message || !submit) {
        throw new Error('The password-change form is incomplete.');
    }
    const setupWithEmailLink =
        currentAuthUser?.app_metadata?.password_setup_pending === true;
    currentPasswordField.hidden = setupWithEmailLink;
    currentPassword.required = !setupWithEmailLink;
    const title = document.getElementById('password-change-title');
    const description = document.getElementById('password-change-description');
    if (setupWithEmailLink) {
        title.textContent = 'Set your password';
        description.textContent =
            'Your email is confirmed. Choose a secure password before accessing clinic records.';
    }

    const setMessage = text => {
        message.textContent = text;
        message.hidden = !text;
    };
    const updateRequirements = () => {
        const state = getPasswordRequirementState(newPassword.value);
        Object.entries(state).forEach(([rule, valid]) => {
            document.querySelector(`[data-password-rule="${rule}"]`)
                ?.classList.toggle('is-valid', valid);
        });
        return state;
    };

    document.querySelectorAll('[data-password-visibility]').forEach(button => {
        button.addEventListener('click', () => {
            const input = document.getElementById(button.dataset.passwordVisibility);
            if (!input) return;
            const visible = input.type === 'password';
            input.type = visible ? 'text' : 'password';
            button.textContent = visible ? 'Hide' : 'Show';
            button.setAttribute('aria-label', `${visible ? 'Hide' : 'Show'} password`);
        });
    });
    newPassword.addEventListener('input', () => {
        updateRequirements();
        setMessage('');
    });
    currentPassword.addEventListener('input', () => setMessage(''));
    confirmPassword.addEventListener('input', () => setMessage(''));

    form.addEventListener('submit', async event => {
        event.preventDefault();
        const passwordState = updateRequirements();
        if (!Object.values(passwordState).every(Boolean)) {
            setMessage('Meet every password requirement before continuing.');
            return;
        }
        if (newPassword.value !== confirmPassword.value) {
            setMessage('The new passwords do not match.');
            return;
        }
        if (!setupWithEmailLink && newPassword.value === currentPassword.value) {
            setMessage('Choose a new password different from your temporary password.');
            return;
        }

        submit.disabled = true;
        submit.textContent = 'Updating...';
        setMessage('');
        try {
            const { data, error } = await db.functions.invoke('complete-password-change', {
                body: setupWithEmailLink
                    ? {
                        setupWithEmailLink: true,
                        newPassword: newPassword.value
                    }
                    : {
                        currentPassword: currentPassword.value,
                        newPassword: newPassword.value
                    }
            });
            if (error) {
                let errorMessage = error.message || 'Could not change your password.';
                if (error.context && typeof error.context.json === 'function') {
                    try {
                        const response = await error.context.json();
                        errorMessage = response.error || errorMessage;
                    } catch (readError) {
                        console.error('Could not read the password-change error:', readError);
                    }
                }
                throw new Error(errorMessage);
            }
            if (data?.success !== true || data?.requireFreshLogin !== true) {
                throw new Error('The password-change service returned an invalid response.');
            }

            form.reset();
            try {
                const { error: signOutError } =
                    await db.auth.signOut({ scope: 'local' });
                if (signOutError) throw signOutError;
            } catch (signOutError) {
                console.error('Could not clear the completed password-change session:', signOutError);
            }
            clearSensitiveApplicationData(currentAuthUser?.id);
            window.location.replace('index.html?password=changed');
        } catch (error) {
            setMessage(error.message || 'Could not change your password.');
        } finally {
            submit.disabled = false;
            submit.textContent = 'Update Password';
        }
    });

    document.getElementById('password-change-signout')
        ?.addEventListener('click', settingsLogout);
    updateRequirements();
}

function initializeRoleBasedControls() {
    const addStaffAccountButton =
        document.getElementById('add-staff-account-button');
    if (addStaffAccountButton) {
        const isAdmin = currentUserRole === 'admin';
        addStaffAccountButton.hidden = !isAdmin;
        addStaffAccountButton.classList.toggle('hidden', !isAdmin);
    }

    const addPatientButton = document.getElementById('add-patient-button');
    if (addPatientButton) {
        addPatientButton.hidden = !canManagePatients();
        addPatientButton.classList.toggle('hidden', !canManagePatients());
    }

    const addAppointmentButton =
        document.getElementById('add-appointment-button');
    if (addAppointmentButton) {
        const canManage = canManageAppointments();
        addAppointmentButton.hidden = !canManage;
        addAppointmentButton.classList.toggle('hidden', !canManage);
    }
}

function canManageAppointments() {
    return canManagePatients();
}

function applyNavigationPermissions(role = '') {
    const normalizedRole = String(role).trim().toLowerCase();
    document.querySelectorAll('[data-nav-item]').forEach(item => {
        const allowedRoles =
            NAVIGATION_ROLE_PERMISSIONS[item.dataset.navItem] || [];
        const visible = allowedRoles.includes(normalizedRole);
        item.hidden = !visible;
        item.classList.toggle('hidden', !visible);
        item.setAttribute('aria-hidden', String(!visible));
    });
}

function enforcePageAccess() {
    const page = document.body.dataset.page;
    if (page === 'change-password') {
        return currentStaff?.must_change_password === true;
    }
    const permissionKey = page === 'settings' ? 'system-settings' : page;
    const allowedRoles = NAVIGATION_ROLE_PERMISSIONS[permissionKey] || [];

    if (allowedRoles.includes(currentUserRole)) return true;

    window.location.replace('dashboard.html');
    return false;
}

// --- 2. TIME CONVERSION HELPERS ---
function formatTimeString(timeStr) {
    if (!timeStr) return '';
    const parts = timeStr.split(':');
    let hour = parseInt(parts[0], 10);
    const minute = parts[1] || '00';
    const period = hour >= 12 ? 'PM' : 'AM';
    hour = hour % 12 || 12;
    return `${String(hour).padStart(2, '0')}:${minute} ${period}`;
}

function formatTimeRange(start, end) {
    if (!start) return '';
    if (!end) return formatTimeString(start);
    return `${formatTimeString(start)} - ${formatTimeString(end)}`;
}

function parseTimeRange(slotStr) {
    const parts = slotStr.split('-').map(s => s.trim());
    const parseTime = (tStr) => {
        const match = tStr.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
        if (!match) return null;
        let hour = parseInt(match[1], 10);
        const minute = match[2];
        const period = match[3].toUpperCase();
        if (period === 'PM' && hour < 12) hour += 12;
        if (period === 'AM' && hour === 12) hour = 0;
        return `${String(hour).padStart(2, '0')}:${minute}:00`;
    };
    return {
        start_time: parseTime(parts[0]) || '00:00:00',
        end_time: parts[1] ? parseTime(parts[1]) : null
    };
}

function timeRangeOverlaps(firstRange, secondRange) {
    const first = parseTimeRange(firstRange);
    const second = parseTimeRange(secondRange);
    if (!first.end_time || !second.end_time) return false;

    const toMinutes = value => {
        const [hour, minute] = value.split(':').map(Number);
        return hour * 60 + minute;
    };
    return toMinutes(first.start_time) < toMinutes(second.end_time) &&
        toMinutes(first.end_time) > toMinutes(second.start_time);
}

async function hasAppointmentTimeConflict(staffId, date, startTime, endTime, excludeId = '') {
    let query = db
        .from('appointments')
        .select('id')
        .eq('staff_id', staffId)
        .eq('appointment_date', date)
        .lt('start_time', endTime)
        .gt('end_time', startTime)
        .or('status.is.null,status.not.in.("Completed","completed","Done","done","Cancelled","cancelled","Canceled","canceled","No-show","no-show","No Show","no show","no_show","Needs Review","needs review","Needs_Review","needs_review")')
        .limit(1);
    if (excludeId) query = query.neq('id', excludeId);

    const { data, error } = await query;
    if (error) throw error;
    return Boolean(data?.length);
}

// --- 3. SUPABASE DATABASE API FETCHERS ---
async function fetchStaffRecords() {
    const { data, error } = await db
        .from('staff')
        .select('staff_id, full_name, specialization, role, status')
        .order('full_name', { ascending: true });
    
    if (error) {
        console.error('Error fetching staff:', error);
        appData.doctorsError = error.message || 'Could not load doctors.';
        appData.staffDirectory = [];
        return [];
    }
    appData.doctorsError = '';
    appData.staffDirectory = (data || []).map(s => ({
        id: s.staff_id,
        staff_id: s.staff_id,
        name: s.full_name,
        specialty: s.specialization || '',
        role: String(s.role || '').trim().toLowerCase(),
        status: String(s.status || '').trim().toLowerCase()
    }));
    return appData.staffDirectory
        .filter(s => {
            const role = String(s.role || '').trim().toLowerCase();
            return role ? role === 'doctor' || role === 'physician' : Boolean(String(s.specialty || '').trim());
        })
        .map(s => ({
            id: s.staff_id,
            staff_id: s.staff_id,
            name: s.name,
            specialty: s.specialty || s.role || 'General Practitioner',
            services: getDoctorServices({ specialty: s.specialty }),
            time: 'By Appointment',
            avatar: './images/babydududocslogo.jpg',
            status: s.status
        }));
}

async function fetchStaffAvailability() {
    const { data, error } = await db
        .from('staff_availability')
        .select('availability_id, staff_id, day_of_week, start_time, end_time, schedule_type')
        .order('staff_id', { ascending: true })
        .order('day_of_week', { ascending: true })
        .order('start_time', { ascending: true });

    if (error) {
        console.error('Error fetching staff availability:', error);
        appData.staffAvailabilityError = error.message || 'Could not load staff availability.';
        return [];
    }

    appData.staffAvailabilityError = '';
    return data || [];
}

async function fetchManagedStaffDirectory() {
    const { data, error } = await db.functions.invoke('admin-profiles', {
        body: { action: 'list' }
    });

    if (error) {
        console.error('Error fetching managed staff profiles:', error);
        appData.staffDirectory = [];
        appData.staffDirectoryError = error.message || 'Could not load staff profiles.';
        return;
    }

    if (!Array.isArray(data?.profiles)) {
        appData.staffDirectory = [];
        appData.staffDirectoryError = 'The staff profile service returned invalid data.';
        return;
    }

    appData.staffDirectory = data.profiles.map(profile => ({
        id: profile.staff_id,
        staff_id: profile.staff_id,
        name: profile.full_name,
        specialty: profile.specialization || '',
        role: String(profile.role || '').trim().toLowerCase(),
        status: String(profile.status || '').trim().toLowerCase(),
        email: profile.email || '',
        has_auth_account: profile.has_auth_account === true,
        must_change_password: profile.must_change_password === true
    }));
    appData.staffDirectoryError = '';
}

async function fetchPatients() {
    const { data, error } = await db
        .from('patients')
        .select('*')
        .order('full_name', { ascending: true });
    
    if (error) {
        console.error('Error fetching patients:', error);
        appData.patientsError = error.message;
        return [];
    }
    appData.patientsError = '';
    return data || [];
}

function scopeAppointmentsToCurrentUser(query) {
    if (!currentAuthUser?.id || !currentStaff?.staff_id) {
        throw new Error('Authentication must be initialized before loading appointments.');
    }

    if (currentUserRole === 'doctor') {
        return query.eq('staff_id', currentStaff.staff_id);
    }
    return query;
}

async function fetchAppointments() {
    let query = db
        .from('appointments')
        .select(`
            id,
            patient_id,
            staff_id,
            service_type,
            appointment_date,
            start_time,
            end_time,
            notes,
            status,
            patients ( id, full_name ),
            staff ( staff_id, full_name, specialization )
        `, { count: 'exact' })
        .order('appointment_date', { ascending: true });
    query = scopeAppointmentsToCurrentUser(query);

    const { data, error, count } = await query;

    if (error) {
        console.warn('Relational fetch failed, attempting fallback query:', error.message);
        
        let fallbackQuery = db
            .from('appointments')
            .select('*', { count: 'exact' })
            .order('appointment_date', { ascending: true });
        fallbackQuery = scopeAppointmentsToCurrentUser(fallbackQuery);
        const { data: simpleData, error: simpleError, count: simpleCount } =
            await fallbackQuery;

        if (simpleError) {
            console.error('Error fetching appointments:', simpleError);
            throw simpleError;
        }

        appData.appointmentsTotal = simpleCount ?? (simpleData || []).length;
        return (simpleData || []).map(item => {
            const patientObj = appData.patients.find(p => String(p.id) === String(item.patient_id));
            const staffObj = appData.doctors.find(d => String(d.staff_id || d.id) === String(item.staff_id));
            return {
                id: item.id,
                patient_id: item.patient_id,
                patient: patientObj?.full_name || 'Unknown Patient',
                staff_id: item.staff_id,
                doctor: staffObj?.name || 'Unknown Staff',
                service: item.service_type,
                date: item.appointment_date,
                time: formatTimeRange(item.start_time, item.end_time),
                notes: item.notes || '',
                status: item.status || 'Scheduled'
            };
        });
    }

    appData.appointmentsTotal = count ?? (data || []).length;
    return (data || []).map(item => ({
        id: item.id,
        patient_id: item.patient_id,
        patient: item.patients?.full_name || 'Unknown Patient',
        staff_id: item.staff_id,
        doctor: item.staff?.full_name || 'Unknown Staff',
        service: item.service_type,
        date: item.appointment_date,
        time: formatTimeRange(item.start_time, item.end_time),
        notes: item.notes || '',
        status: item.status || 'Scheduled'
    }));
}

async function fetchInquiries() {
    const { data, error } = await db
        .from('inquiries')
        .select('*')
        .order('created_at', { ascending: false });

    if (error) {
        console.error('Error fetching inquiries:', error);

        showToast(
            `Failed to load inquiries: ${error.message}`
        );

        throw error;
    }

    return (data || []).map(inq => ({
        id: inq.inquiry_id,
        patient: inq.patient_name || 'Guest Patient',
        email: inq.email || '',
        contactNumber: inq.contact_number || '',
        subject: inq.subject || '',
        category: inq.category || (String(inq.subject || '').match(/^\[([^\]]+)\]/) || [])[1] || '',
        question: inq.message || inq.subject || '',
        status: inq.status || 'Pending',
        responseStatus: inq.response_status || 'unknown',
        resolutionStatus: inq.resolution_status || 'unknown',
        respondedAt: inq.responded_at || '',
        createdAt: inq.created_at || ''
    }));
}

async function fetchInquiryResponses() {
    const inquiryIds = appData.inquiries.map(inquiry => inquiry.id);
    if (inquiryIds.length === 0) return [];

    const { data, error } = await db
        .from('inquiry_responses')
        .select('response_id, inquiry_id, response_body, recipient_email, sender_email, sent_by, sent_at')
        .in('inquiry_id', inquiryIds)
        .eq('delivery_status', 'sent')
        .order('sent_at', { ascending: true });

    if (error) throw error;
    return (data || []).map(response => ({
        id: response.response_id,
        inquiryId: response.inquiry_id,
        body: response.response_body || '',
        recipient: response.recipient_email || '',
        sender: response.sender_email || '',
        sentBy: response.sent_by || '',
        sentAt: response.sent_at || ''
    }));
}

async function fetchActivities() {
    const { data, error } = await db
        .from('activity_logs')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(10);

    if (error) {
        console.error('Error fetching activity logs:', error);
        return [];
    }
    return (data || []).map(act => ({
        user: act.actor_name || act.user || (act.auth_user_id ? 'Clinic team member' : 'System automation'),
        action: act.action || act.description || 'Performed action',
        time: act.created_at ? new Date(act.created_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : ''
    }));
}

async function recordActivity(action, description) {
    if (!currentAuthUser?.id) {
        return new Error('Activity cannot be recorded before authentication.');
    }

    const { data: { user }, error: authError } = await db.auth.getUser();
    if (authError) {
        console.error('Could not verify the activity actor:', authError);
        return authError;
    }
    if (!user || user.id !== currentAuthUser.id) {
        return new Error('The authenticated user changed. Please sign in again.');
    }

    const { error } = await db.from('activity_logs').insert([{
        auth_user_id: user.id,
        actor_name: currentStaff?.full_name || user.email || 'Clinic Staff',
        action,
        description
    }]);
    if (error) {
        console.error('Could not record activity:', error);
        return error;
    }

    appData.activities.unshift({
        user: currentStaff?.full_name || user.email || 'Clinic Staff',
        action,
        time: 'Just now'
    });
    appData.activities = appData.activities.slice(0, 10);
    renderActivityStream();
    return null;
}

// --- 4. DATA INITIALIZATION PROCEDURE ---
async function loadAllDatabaseRecords() {
    appData.appointmentsLoading = true;
    appData.patientsLoading = true;
    appData.appointmentsError = '';

    try {
        const [doctorsRes, availabilityRes, patientsRes, inquiriesRes, activitiesRes] = await Promise.all([
            fetchStaffRecords(),
            document.body.dataset.page === 'staff' ? fetchStaffAvailability() : Promise.resolve([]),
            fetchPatients(),
            fetchInquiries(),
            fetchActivities()
        ]);

        appData.doctors = doctorsRes;
        appData.staffAvailability = availabilityRes;
        appData.patients = patientsRes;
        appData.inquiries = inquiriesRes;
        appData.inquiryResponses = [];
        appData.inquiryResponsesError = '';
        if (document.body.dataset.page === 'inquiries') {
            try {
                appData.inquiryResponses = await fetchInquiryResponses();
            } catch (error) {
                appData.inquiryResponsesError =
                    error.message || 'Could not load email response history.';
                console.error('Error fetching inquiry response history:', error);
            }
        }
        appData.activities = activitiesRes;
        appData.staffDirectoryError = '';
        if (document.body.dataset.page === 'staff' && currentUserRole === 'admin') {
            await fetchManagedStaffDirectory();
        }

        // Fetch appointments after doctors and patients exist for fallback resolution
        try {
            appData.appointments = await fetchAppointments();
            await markPastAppointmentsForReview();
        } catch (error) {
            appData.appointmentsError = error.message || 'Could not load appointments.';
            throw error;
        }
    } catch (error) {
        console.error('Database load error detail:', error);
        showToast(`Failed to sync database: ${error.message || 'Check console log'}`);
    } finally {
        appData.appointmentsLoading = false;
        appData.patientsLoading = false;
        
        renderDoctorSidebar();
        renderStaffDirectory();
        renderPatientsTable();
        renderDashboardMetrics();
        renderInquiriesAndFeedback();
        renderActivityStream();
        renderMiniCalendar();
        populateSelects();
        initAppointmentControls();
        initializePastAppointmentReview();
    }
}

// --- 5. NAVIGATION & TAB SWITCHING ---
function switchTab(tabId) {
    const pages = {
        dashboard: 'dashboard.html',
        patients: 'patients.html',
        appointments: 'appointments.html',
        reports: 'reports.html',
        inquiries: 'inquiries.html',
        staff: 'staff.html',
        settings: 'settings.html'
    };
    const page = pages[tabId];
    if (!page) return;

    const permissionKey = tabId === 'settings' ? 'system-settings' : tabId;
    const allowedRoles = NAVIGATION_ROLE_PERMISSIONS[permissionKey] || [];
    const role = String(currentUserRole || '').trim().toLowerCase();
    if (!allowedRoles.includes(role)) {
        showToast('You do not have permission to access this page.');
        return;
    }

    window.location.href = page;
}

function initializePageNavigation() {
    const page = document.body.dataset.page;
    applyNavigationPermissions();
    document.querySelectorAll('[data-page-link]').forEach(link => {
        if (!link.id && !link.closest('.mobile-navigation')) return;
        const active = link.dataset.pageLink === page;
        if (link.id) {
            link.classList.toggle('bg-brand-600', active);
            link.classList.toggle('text-white', active);
            link.classList.toggle('shadow-sm', active);
            link.classList.toggle('text-slate-600', !active);
            link.classList.toggle('hover:text-slate-900', !active);
        } else {
            link.classList.toggle('bg-brand-600', active);
            link.classList.toggle('text-white', active);
            link.classList.toggle('rounded-full', active);
            link.classList.toggle('text-slate-600', !active);
        }
    });
    const settingsButton = document.getElementById('settings-nav-button');
    if (settingsButton) {
        const active = page === 'settings';
        settingsButton.classList.toggle('is-active', active);
        settingsButton.setAttribute('aria-pressed', String(active));
    }
}

// --- 6. UI RENDERING FUNCTIONS ---
function renderDoctorSidebar() {
    const container = document.getElementById('doctor-list-container');
    if (!container) return;

    container.innerHTML = appData.doctors.map(doc => `
        <article class="doctor-schedule-item">
            <div class="doctor-schedule-avatar" aria-hidden="true">${escapeHtml(getInitials(doc.name))}</div>
            <div class="doctor-schedule-info">
                <p class="doctor-schedule-name">${escapeHtml(doc.name)}</p>
                <p class="doctor-schedule-specialty">${escapeHtml(doc.specialty)}</p>
            </div>
            <div class="doctor-schedule-hours">
                <i data-lucide="clock" aria-hidden="true"></i>
                <span>${escapeHtml(doc.time)}</span>
            </div>
        </article>
    `).join('');
    if (window.lucide) lucide.createIcons();
}

function renderStaffDirectory() {
    const container = document.getElementById('staff-grid-container');
    if (!container) return;

    const availabilityError = appData.staffAvailabilityError
        ? `<p class="staff-directory-message staff-directory-error" role="alert">Could not load staff availability: ${escapeHtml(appData.staffAvailabilityError)}</p>`
        : '';

    if (appData.staffDirectoryError) {
        container.innerHTML = `${availabilityError}<p class="staff-directory-message staff-directory-error" role="alert">Could not load staff profiles: ${escapeHtml(appData.staffDirectoryError)}</p>`;
        return;
    }

    if (appData.doctorsError) {
        container.innerHTML = `${availabilityError}<p class="staff-directory-message staff-directory-error" role="alert">Could not load staff: ${escapeHtml(appData.doctorsError)}</p>`;
        return;
    }

    const searchQuery = (document.getElementById('staff-search-input')?.value || '').trim().toLowerCase();
    const staffRecords = appData.staffDirectory || [];
    if (!staffRecords.length) {
        container.innerHTML = `${availabilityError}<p class="staff-directory-message">No staff records found.</p>`;
        return;
    }

    const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const visibleStaff = staffRecords.filter(staff => {
        const role = String(staff.role || '').toLowerCase();
        const isDoctor = role === 'doctor' || role === 'physician';
        const status = String(staff.status || '').toLowerCase();
        const matchesRole = staffDirectoryFilters.role !== 'doctors' || isDoctor;
        const matchesStatus = staffDirectoryFilters.status === 'all' || status === staffDirectoryFilters.status;
        const searchableText = `${staff.name || ''} ${staff.specialty || ''} ${staff.role || ''}`.toLowerCase();
        return matchesRole && matchesStatus && (!searchQuery || searchableText.includes(searchQuery));
    });

    if (!visibleStaff.length) {
        container.innerHTML = `${availabilityError}<p class="staff-directory-message">No staff match your search or filters.</p>`;
        return;
    }

    container.innerHTML = `${availabilityError}${visibleStaff.map(staff => {
        const staffAvailability = appData.staffAvailability
            .filter(row => String(row.staff_id) === String(staff.staff_id))
            .sort((a, b) =>
                weekdaySortIndex(a.day_of_week, weekdays) - weekdaySortIndex(b.day_of_week, weekdays) ||
                String(a.start_time).localeCompare(String(b.start_time))
            );
        const availabilityContent = appData.staffAvailabilityError
            ? '<p class="staff-availability-empty staff-availability-error">Schedule unavailable.</p>'
            : staffAvailability.length
                ? renderAvailabilitySummary(staffAvailability, weekdays)
                : '<p class="staff-availability-empty">No availability scheduled.</p>';
        const status = String(staff.status || '').trim().toLowerCase();
        const statusLabel = status === 'active' ? 'Active' : status === 'inactive' ? 'Inactive' : 'Unknown';
        const roleLabel = staff.role ? staff.role.replace(/_/g, ' ') : 'Staff';
        const role = String(staff.role || '').toLowerCase();
        const isDoctor = role === 'doctor' || role === 'physician';
        const canEditProfile = currentUserRole === 'admin';
        const canResetPassword =
            currentUserRole === 'admin' && staff.has_auth_account === true;

        return `
            <article class="staff-practitioner-card">
                <div class="staff-card-header">
                    <div class="staff-profile-initials" aria-hidden="true">${escapeHtml(getInitials(staff.name || ''))}</div>
                    <div class="staff-card-identity">
                        <h2>${escapeHtml(staff.name || 'Unnamed staff member')}</h2>
                        <p>${escapeHtml(staff.specialty || (isDoctor ? 'General Practitioner' : 'No specialization listed'))}</p>
                    </div>
                    <span class="staff-status-badge staff-status-${escapeHtml(status || 'unknown')}">${statusLabel}</span>
                </div>
                <div class="staff-card-role">${escapeHtml(roleLabel)}</div>
                ${staff.must_change_password ? '<p class="staff-account-required-note">Password change required at next sign-in.</p>' : ''}
                <section class="staff-card-availability" aria-label="Availability">
                    <h3><i data-lucide="calendar-clock" aria-hidden="true"></i>Availability</h3>
                    ${availabilityContent}
                </section>
                <div class="staff-card-actions">
                    <button type="button" class="staff-action-primary" data-view-schedule="${escapeHtml(staff.staff_id)}">
                        <i data-lucide="calendar-days" aria-hidden="true"></i>View Schedule
                    </button>
                    ${canEditProfile ? `
                        <button type="button" class="staff-action-secondary" data-edit-staff-profile="${escapeHtml(staff.staff_id)}" aria-label="Edit profile for ${escapeHtml(staff.name || 'staff profile')}">
                            <i data-lucide="user-round-pen" aria-hidden="true"></i>Edit profile
                        </button>
                    ` : ''}
                    ${canResetPassword ? `
                        <button type="button" class="staff-action-secondary" data-reset-staff-password="${escapeHtml(staff.staff_id)}">
                            <i data-lucide="key-round" aria-hidden="true"></i>Reset password
                        </button>
                        <button type="button" class="staff-action-secondary" data-staff-status-action="${status === 'active' ? 'deactivate' : 'reactivate'}" data-staff-id="${escapeHtml(staff.staff_id)}">
                            <i data-lucide="${status === 'active' ? 'user-round-x' : 'user-round-check'}" aria-hidden="true"></i>${status === 'active' ? 'Deactivate' : 'Reactivate'}
                        </button>
                    ` : ''}
                </div>
            </article>
        `;
    }).join('')}`;
    if (window.lucide) lucide.createIcons();
}

function weekdaySortIndex(day, weekdays) {
    const index = weekdays.indexOf(String(day || ''));
    return index === -1 ? weekdays.length : index;
}

function formatScheduleType(scheduleType) {
    return String(scheduleType || 'regular')
        .replace(/[_-]+/g, ' ')
        .replace(/\b\w/g, character => character.toUpperCase());
}

function formatConsecutiveDays(days, weekdays) {
    const sortedDays = [...days].sort((a, b) =>
        weekdaySortIndex(a, weekdays) - weekdaySortIndex(b, weekdays)
    );
    const ranges = [];
    let rangeStart = null;
    let previousIndex = null;
    let previousDay = null;

    sortedDays.forEach(day => {
        const index = weekdaySortIndex(day, weekdays);
        if (rangeStart === null) {
            rangeStart = day;
        } else if (index !== previousIndex + 1) {
            ranges.push(rangeStart === previousDay ? rangeStart : `${rangeStart} – ${previousDay}`);
            rangeStart = day;
        }
        previousIndex = index;
        previousDay = day;
    });
    if (rangeStart !== null) {
        ranges.push(rangeStart === previousDay ? rangeStart : `${rangeStart} – ${previousDay}`);
    }
    return ranges.join(', ');
}

function renderAvailabilitySummary(rows, weekdays) {
    const typeGroups = new Map();
    rows.forEach(row => {
        const scheduleType = String(row.schedule_type || 'regular').trim().toLowerCase();
        const day = String(row.day_of_week || '');
        const timeRange = row.start_time
            ? formatTimeRange(row.start_time, row.end_time)
            : 'Time not specified';
        if (!typeGroups.has(scheduleType)) typeGroups.set(scheduleType, new Map());
        const dayGroups = typeGroups.get(scheduleType);
        const summaryDay = day || 'By appointment';
        if (!dayGroups.has(summaryDay)) dayGroups.set(summaryDay, new Set());
        dayGroups.get(summaryDay).add(timeRange);
    });

    return `<div class="staff-availability-groups">${Array.from(typeGroups, ([scheduleType, dayGroups]) => {
        const timePatterns = new Map();
        dayGroups.forEach((timeRanges, day) => {
            const sortedTimes = Array.from(timeRanges).sort();
            const key = sortedTimes.join('|');
            if (!timePatterns.has(key)) timePatterns.set(key, { days: [], times: sortedTimes });
            timePatterns.get(key).days.push(day);
        });
        const patterns = Array.from(timePatterns.values())
            .sort((a, b) => weekdaySortIndex(a.days[0], weekdays) - weekdaySortIndex(b.days[0], weekdays));
        return `
            <div class="staff-availability-group">
                <span class="staff-schedule-type">${escapeHtml(formatScheduleType(scheduleType))}</span>
                ${patterns.map(pattern => `
                    <p class="staff-availability-line">
                        <span>${escapeHtml(formatConsecutiveDays(pattern.days, weekdays))}</span>
                        <span>${pattern.times.map(escapeHtml).join('<br>')}</span>
                    </p>
                `).join('')}
            </div>
        `;
    }).join('')}</div>`;
}

let lastStaffScheduleTrigger = null;
let lastStaffEditorTrigger = null;
let activeStaffScheduleEditorId = null;
let activeStaffEditingAvailabilityId = null;

function showStaffSchedule(staffId) {
    const dialog = document.getElementById('staff-schedule-dialog');
    const title = document.getElementById('staff-schedule-title');
    const content = document.getElementById('staff-schedule-content');
    const editButton = document.getElementById('staff-schedule-edit');
    const staff = (appData.staffDirectory || []).find(item => String(item.staff_id) === String(staffId));
    if (!dialog || !title || !content || !staff) return;

    const role = String(staff.role || '').trim().toLowerCase();
    if (editButton) {
        editButton.hidden = currentUserRole !== 'admin' ||
            !['doctor', 'physician'].includes(role);
        editButton.dataset.staffId = String(staff.staff_id);
    }
    title.textContent = `${staff.name || 'Staff member'} schedule`;
    const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const rows = appData.staffAvailability
        .filter(row => String(row.staff_id) === String(staffId))
        .sort((a, b) =>
            weekdaySortIndex(a.day_of_week, weekdays) - weekdaySortIndex(b.day_of_week, weekdays) ||
            String(a.start_time).localeCompare(String(b.start_time))
        );

    if (appData.staffAvailabilityError) {
        content.innerHTML = `<p class="staff-schedule-empty staff-availability-error">Could not load this schedule: ${escapeHtml(appData.staffAvailabilityError)}</p>`;
    } else if (!rows.length) {
        content.innerHTML = '<p class="staff-schedule-empty">No availability scheduled.</p>';
    } else {
        const groupedDays = new Map();
        rows.forEach(row => {
            const day = String(row.day_of_week || 'By appointment');
            if (!groupedDays.has(day)) groupedDays.set(day, []);
            groupedDays.get(day).push(row);
        });
        content.innerHTML = Array.from(groupedDays, ([day, dayRows]) => `
            <section class="staff-schedule-day">
                <h3>${escapeHtml(day)}</h3>
                <ul>
                    ${dayRows.map(row => `
                        <li>
                            <span class="staff-schedule-type">${escapeHtml(formatScheduleType(row.schedule_type))}</span>
                            <span>${escapeHtml(row.start_time ? formatTimeRange(row.start_time, row.end_time) : 'Time not specified')}</span>
                        </li>
                    `).join('')}
                </ul>
            </section>
        `).join('');
    }

    lastStaffScheduleTrigger = document.activeElement;
    dialog.hidden = false;
    dialog.setAttribute('aria-hidden', 'false');
    document.getElementById('staff-schedule-close')?.focus();
    if (window.lucide) lucide.createIcons();
}

function closeStaffSchedule() {
    const dialog = document.getElementById('staff-schedule-dialog');
    if (!dialog || dialog.hidden) return;
    dialog.hidden = true;
    dialog.setAttribute('aria-hidden', 'true');
    lastStaffScheduleTrigger?.focus();
}

function renderStaffAvailabilityEditorList(staffId) {
    const list = document.getElementById('staff-schedule-editor-list');
    if (!list) return;

    const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    const rows = appData.staffAvailability
        .filter(row => String(row.staff_id) === String(staffId))
        .sort((a, b) =>
            weekdaySortIndex(a.day_of_week, weekdays) - weekdaySortIndex(b.day_of_week, weekdays) ||
            String(a.start_time).localeCompare(String(b.start_time))
        );

    if (!rows.length) {
        list.innerHTML = '<p class="staff-schedule-empty">No availability yet. Add a schedule to get started.</p>';
        return;
    }

    list.innerHTML = rows.map(row => `
        <article class="staff-editor-entry">
            <div class="staff-editor-entry-info">
                <span class="staff-editor-entry-title">${escapeHtml(row.day_of_week || 'By appointment')} · ${escapeHtml(formatScheduleType(row.schedule_type))}</span>
                <span class="staff-editor-entry-detail">${escapeHtml(row.start_time ? formatTimeRange(row.start_time, row.end_time) : 'Time not specified')}</span>
            </div>
            <div class="staff-editor-entry-actions">
                <button type="button" data-edit-availability="${escapeHtml(row.availability_id)}">Edit</button>
                <button type="button" class="staff-editor-delete" data-delete-availability="${escapeHtml(row.availability_id)}">Delete</button>
            </div>
        </article>
    `).join('');
}

function showStaffScheduleEditorMessage(message) {
    const element = document.getElementById('staff-schedule-editor-message');
    if (!element) return;
    element.textContent = message;
    element.hidden = false;
}

function clearStaffScheduleEditorMessages() {
    const message = document.getElementById('staff-schedule-editor-message');
    const formError = document.getElementById('staff-schedule-editor-form-error');
    if (message) {
        message.textContent = '';
        message.hidden = true;
    }
    if (formError) {
        formError.textContent = '';
        formError.hidden = true;
    }
}

function setStaffAvailabilityEditorForm({ availabilityId = null, row = null } = {}) {
    const form = document.getElementById('staff-schedule-editor-form');
    const title = document.getElementById('staff-schedule-editor-form-title');
    const saveButton = document.getElementById('staff-schedule-editor-save');
    if (!form || !title || !saveButton) return;

    clearStaffScheduleEditorMessages();
    form.reset();
    activeStaffEditingAvailabilityId = availabilityId;
    title.textContent = availabilityId ? 'Edit availability' : 'Add availability';
    saveButton.textContent = availabilityId ? 'Save changes' : 'Save schedule';
    document.getElementById('staff-editor-day').value = row?.day_of_week || '';
    document.getElementById('staff-editor-start-time').value = row?.start_time
        ? String(row.start_time).slice(0, 5)
        : '';
    document.getElementById('staff-editor-end-time').value = row?.end_time
        ? String(row.end_time).slice(0, 5)
        : '';
    document.getElementById('staff-editor-type').value = row?.schedule_type || 'regular';
    form.hidden = false;
    document.getElementById('staff-editor-day')?.focus();
}

function openStaffScheduleEditor(staffId) {
    if (currentUserRole !== 'admin') {
        showToast('Only administrators can edit practitioner schedules.');
        return;
    }

    const staff = (appData.staffDirectory || []).find(item => String(item.staff_id) === String(staffId));
    if (!staff || !['doctor', 'physician'].includes(String(staff.role || '').toLowerCase())) {
        showToast('A practitioner schedule could not be found.');
        return;
    }

    const dialog = document.getElementById('staff-schedule-editor');
    const title = document.getElementById('staff-schedule-editor-title');
    if (!dialog || !title) return;

    activeStaffScheduleEditorId = staffId;
    title.textContent = `Edit ${staff.name || 'practitioner'} schedule`;
    document.getElementById('staff-schedule-editor-form').hidden = true;
    clearStaffScheduleEditorMessages();
    renderStaffAvailabilityEditorList(staffId);
    if (appData.staffAvailabilityError) {
        showStaffScheduleEditorMessage(`Could not load schedules: ${appData.staffAvailabilityError}`);
    }
    lastStaffEditorTrigger = document.activeElement;
    dialog.hidden = false;
    dialog.setAttribute('aria-hidden', 'false');
    document.getElementById('staff-schedule-editor-close')?.focus();
    if (window.lucide) lucide.createIcons();
}

async function saveStaffAvailability(event) {
    event.preventDefault();
    if (currentUserRole !== 'admin' || !activeStaffScheduleEditorId) {
        showStaffScheduleEditorMessage('Only administrators can edit practitioner schedules.');
        return;
    }

    const formError = document.getElementById('staff-schedule-editor-form-error');
    const saveButton = document.getElementById('staff-schedule-editor-save');
    const dayOfWeek = document.getElementById('staff-editor-day').value || null;
    const startTime = document.getElementById('staff-editor-start-time').value;
    const endTime = document.getElementById('staff-editor-end-time').value;
    const scheduleType = document.getElementById('staff-editor-type').value;

    if (!startTime || !endTime || startTime >= endTime) {
        formError.textContent = 'Enter a valid start and end time. The end time must be later.';
        formError.hidden = false;
        return;
    }

    clearStaffScheduleEditorMessages();
    saveButton.disabled = true;
    try {
        const values = {
            staff_id: activeStaffScheduleEditorId,
            day_of_week: dayOfWeek,
            start_time: startTime,
            end_time: endTime,
            schedule_type: scheduleType
        };
        let savedRow;
        if (activeStaffEditingAvailabilityId) {
            const { data, error } = await db
                .from('staff_availability')
                .update(values)
                .eq('availability_id', activeStaffEditingAvailabilityId)
                .eq('staff_id', activeStaffScheduleEditorId)
                .select('availability_id, staff_id, day_of_week, start_time, end_time, schedule_type')
                .maybeSingle();
            if (error) throw error;
            if (!data) throw new Error('This schedule entry no longer exists. Refresh and try again.');
            savedRow = data;
            appData.staffAvailability = appData.staffAvailability.map(row =>
                String(row.availability_id) === String(savedRow.availability_id) ? savedRow : row
            );
        } else {
            const { data, error } = await db
                .from('staff_availability')
                .insert(values)
                .select('availability_id, staff_id, day_of_week, start_time, end_time, schedule_type')
                .single();
            if (error) throw error;
            savedRow = data;
            appData.staffAvailability.push(savedRow);
        }

        appData.staffAvailabilityError = '';
        document.getElementById('staff-schedule-editor-form').hidden = true;
        activeStaffEditingAvailabilityId = null;
        renderStaffAvailabilityEditorList(activeStaffScheduleEditorId);
        renderStaffDirectory();
        showToast('Schedule saved successfully.');
    } catch (error) {
        console.error('Could not save practitioner availability:', error);
        formError.textContent = `Could not save schedule: ${error.message || 'Please try again.'}`;
        formError.hidden = false;
    } finally {
        saveButton.disabled = false;
    }
}

async function deleteStaffAvailability(availabilityId) {
    if (currentUserRole !== 'admin' || !activeStaffScheduleEditorId) {
        showStaffScheduleEditorMessage('Only administrators can edit practitioner schedules.');
        return;
    }
    if (!window.confirm('Delete this availability entry?')) return;

    try {
        const { data, error } = await db
            .from('staff_availability')
            .delete()
            .eq('availability_id', availabilityId)
            .eq('staff_id', activeStaffScheduleEditorId)
            .select('availability_id')
            .maybeSingle();
        if (error) throw error;
        if (!data) throw new Error('This schedule entry could not be found. Refresh and try again.');

        appData.staffAvailability = appData.staffAvailability.filter(
            row => String(row.availability_id) !== String(availabilityId)
        );
        renderStaffAvailabilityEditorList(activeStaffScheduleEditorId);
        renderStaffDirectory();
        showToast('Schedule entry deleted.');
    } catch (error) {
        console.error('Could not delete practitioner availability:', error);
        showStaffScheduleEditorMessage(`Could not delete schedule: ${error.message || 'Please try again.'}`);
    }
}

function closeStaffScheduleEditor() {
    const dialog = document.getElementById('staff-schedule-editor');
    if (!dialog || dialog.hidden) return;
    dialog.hidden = true;
    dialog.setAttribute('aria-hidden', 'true');
    document.getElementById('staff-schedule-editor-form').hidden = true;
    activeStaffEditingAvailabilityId = null;
    lastStaffEditorTrigger?.focus();
}

let staffAccountMode = 'create';
let staffAccountTargetId = null;
let staffAccountRequestId = null;
let staffAccountTemporaryPassword = '';

function setStaffAccountPasswordRequirements(password) {
    const state = getPasswordRequirementState(password);
    document.querySelectorAll('#staff-account-password-requirements [data-password-rule]')
        .forEach(item => {
            item.classList.toggle('is-valid', state[item.dataset.passwordRule] === true);
        });
    return state;
}

function generateTemporaryPassword() {
    const cryptoApi = window.crypto;
    if (!cryptoApi || typeof cryptoApi.getRandomValues !== 'function') {
        throw new Error('Secure temporary password generation is not available in this browser.');
    }

    const characterSets = [
        'abcdefghijklmnopqrstuvwxyz',
        'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        '0123456789'
    ];
    const characters = characterSets.join('');
    const randomIndex = max => {
        const limit = 256 - (256 % max);
        const randomByte = new Uint8Array(1);
        do {
            cryptoApi.getRandomValues(randomByte);
        } while (randomByte[0] >= limit);
        return randomByte[0] % max;
    };

    const passwordCharacters = characterSets.map(characterSet =>
        characterSet[randomIndex(characterSet.length)]
    );
    while (passwordCharacters.length < 18) {
        passwordCharacters.push(characters[randomIndex(characters.length)]);
    }
    for (let index = passwordCharacters.length - 1; index > 0; index -= 1) {
        const swapIndex = randomIndex(index + 1);
        [passwordCharacters[index], passwordCharacters[swapIndex]] =
            [passwordCharacters[swapIndex], passwordCharacters[index]];
    }
    return passwordCharacters.join('');
}

function showStaffAccountMessage(message) {
    const element = document.getElementById('staff-account-message');
    if (!element) return;
    element.textContent = message;
    element.hidden = !message;
}

function openStaffAccountModal(mode = 'create', staffId = null) {
    const modal = document.getElementById('staff-account-modal');
    const form = document.getElementById('staff-account-form');
    if (!modal || !form) return;

    const createFields = document.getElementById('staff-account-create-fields');
    const resetTarget = document.getElementById('staff-account-reset-target');
    const title = document.getElementById('staff-account-modal-title');
    const passwordLabel = document.getElementById('staff-account-password-label');
    const submit = document.getElementById('staff-account-submit');
    const passwordInput = document.getElementById('staff-account-password');
    const passwordField = document.getElementById('staff-account-password-field');
    const passwordRequirements = document.getElementById('staff-account-password-requirements');
    const setupNote = document.getElementById('staff-account-setup-note');
    const target = staffId && appData.staffDirectory.find(
        staff => String(staff.staff_id) === String(staffId)
    );

    if (mode === 'reset' && !target) {
        showToast('Could not find this staff account.');
        return;
    }

    let temporaryPassword = '';
    if (mode === 'reset') {
        try {
            temporaryPassword = generateTemporaryPassword();
        } catch (error) {
            showToast(error.message || 'Could not generate a secure temporary password.');
            return;
        }
    }

    if (mode === 'create' && !staffAccountRequestId) form.reset();
    if (mode === 'reset') {
        form.reset();
        staffAccountTargetId = target.staff_id;
        staffAccountRequestId = null;
    } else {
        staffAccountTargetId = null;
    }
    staffAccountMode = mode;
    createFields.hidden = mode !== 'create';
    createFields.querySelectorAll('input, select').forEach(input => {
        input.disabled = mode !== 'create';
    });
    resetTarget.hidden = mode !== 'reset';
    resetTarget.textContent = mode === 'reset'
        ? `Set a new temporary password for ${target.name || 'this staff member'}. They must change it at their next sign-in.`
        : '';
    title.textContent = mode === 'reset' ? 'Reset temporary password' : 'Add Staff Account';
    passwordLabel.textContent = mode === 'reset' ? 'New temporary password' : 'Temporary password';
    submit.textContent = mode === 'reset' ? 'Reset Password' : 'Create Account';
    passwordInput.value = temporaryPassword;
    passwordInput.required = mode === 'reset';
    passwordInput.disabled = mode !== 'reset';
    passwordField.hidden = mode !== 'reset';
    passwordRequirements.hidden = mode !== 'reset';
    setupNote.hidden = mode === 'reset';
    staffAccountTemporaryPassword = temporaryPassword;
    const roleInput = document.getElementById('staff-account-role');
    const specializationField = document.getElementById('staff-account-specialization-field');
    const specializationInput = document.getElementById('staff-account-specialization');
    const showSpecialization = roleInput.value === 'doctor';
    specializationField.hidden = !showSpecialization;
    specializationInput.disabled = !showSpecialization || mode !== 'create';
    showStaffAccountMessage('');
    setStaffAccountPasswordRequirements(passwordInput.value);
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
    if (window.lucide) lucide.createIcons();
    if (mode === 'reset') passwordInput.focus();
    else document.getElementById('staff-account-name').focus();
}

function closeStaffAccountModal() {
    const modal = document.getElementById('staff-account-modal');
    if (!modal) return;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    document.getElementById('staff-account-password').value = '';
    if (!staffAccountRequestId) staffAccountTemporaryPassword = '';
    document.getElementById('add-staff-account-button')?.focus();
    if (staffAccountMode === 'reset') {
        document.getElementById('staff-account-form')?.reset();
        staffAccountTargetId = null;
    }
}

async function callAdminProfiles(body) {
    const { data, error } = await db.functions.invoke('admin-profiles', { body });
    if (!error) return data;

    let message = error.message || 'The staff account request failed.';
    let confirmationRequired = false;
    let upcomingAppointmentCount = 0;
    let accountCreated = false;
    if (error.context && typeof error.context.json === 'function') {
        try {
            const response = await error.context.json();
            message = response.error || message;
            confirmationRequired = response.confirmationRequired === true;
            upcomingAppointmentCount = Number(response.upcomingAppointmentCount) || 0;
            accountCreated = response.accountCreated === true;
        } catch (readError) {
            console.error('Could not read the staff account service error:', readError);
        }
    }
    const requestError = new Error(message);
    requestError.confirmationRequired = confirmationRequired;
    requestError.upcomingAppointmentCount = upcomingAppointmentCount;
    requestError.accountCreated = accountCreated;
    throw requestError;
}

let staffProfileEditTargetId = null;
let lastStaffProfileEditTrigger = null;

function showStaffProfileEditorError(message) {
    const error = document.getElementById('staff-profile-error');
    if (!error) return;
    error.textContent = message;
    error.hidden = !message;
}

function openStaffProfileEditor(staffId) {
    if (currentUserRole !== 'admin') {
        showToast('Only administrators can edit staff profiles.');
        return;
    }

    const staff = (appData.staffDirectory || []).find(
        item => String(item.staff_id) === String(staffId)
    );
    const modal = document.getElementById('staff-profile-modal');
    const form = document.getElementById('staff-profile-form');
    if (!staff || !modal || !form) {
        showToast('Could not find this staff profile.');
        return;
    }

    const emailInput = document.getElementById('staff-profile-email');
    const emailNote = document.getElementById('staff-profile-email-note');
    document.getElementById('staff-profile-name').value = staff.name || '';
    emailInput.value = staff.email || '';
    emailInput.disabled = staff.has_auth_account !== true;
    document.getElementById('staff-profile-role').value = staff.role || 'clinic_staff';
    document.getElementById('staff-profile-specialization').value = staff.specialty || '';
    emailNote.textContent = staff.has_auth_account
        ? ''
        : 'This profile has no linked sign-in account, so its email cannot be changed here.';
    emailNote.hidden = staff.has_auth_account === true;
    showStaffProfileEditorError('');

    staffProfileEditTargetId = staff.staff_id;
    lastStaffProfileEditTrigger = document.activeElement;
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
    document.getElementById('staff-profile-name').focus();
    if (window.lucide) lucide.createIcons();
}

function closeStaffProfileEditor() {
    const modal = document.getElementById('staff-profile-modal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    document.getElementById('staff-profile-form').reset();
    staffProfileEditTargetId = null;
    showStaffProfileEditorError('');
    lastStaffProfileEditTrigger?.focus();
}

function updateSignedInProfileAfterStaffEdit(profile) {
    if (!currentStaff || String(currentStaff.staff_id) !== String(profile.staff_id)) return;

    currentStaff = {
        ...currentStaff,
        full_name: profile.full_name,
        role: profile.role,
        status: profile.status,
        specialization: profile.specialization
    };
    currentUserRole = profile.role;

    try {
        const savedProfile = JSON.parse(
            localStorage.getItem('babydududocs_current_user') || 'null'
        );
        if (savedProfile && String(savedProfile.staffId) === String(profile.staff_id)) {
            savedProfile.fullName = profile.full_name;
            savedProfile.name = profile.full_name;
            savedProfile.email = profile.email || savedProfile.email;
            savedProfile.role = profile.role;
            localStorage.setItem(
                'babydududocs_current_user',
                JSON.stringify(savedProfile)
            );
        }
    } catch (error) {
        console.error('Could not update the signed-in profile cache:', error);
    }

    renderCurrentUserProfile();
    applyNavigationPermissions(profile.role);
}

async function saveStaffProfileEditor(event) {
    event.preventDefault();
    const form = event.currentTarget;
    if (!form.checkValidity()) {
        form.reportValidity();
        return;
    }

    const staff = appData.staffDirectory.find(
        item => String(item.staff_id) === String(staffProfileEditTargetId)
    );
    if (currentUserRole !== 'admin' || !staff) {
        showStaffProfileEditorError('This staff profile is no longer available for editing.');
        return;
    }

    const saveButton = document.getElementById('staff-profile-save');
    const emailInput = document.getElementById('staff-profile-email');
    saveButton.disabled = true;
    showStaffProfileEditorError('');

    try {
        const data = await callAdminProfiles({
            action: 'update',
            staffId: String(staff.staff_id),
            profile: {
                full_name: document.getElementById('staff-profile-name').value.trim(),
                email: emailInput.disabled ? '' : emailInput.value.trim(),
                role: document.getElementById('staff-profile-role').value,
                specialization: document.getElementById('staff-profile-specialization').value.trim(),
                status: staff.status || 'active'
            }
        });
        if (!data?.profile) throw new Error('The staff profile service returned no updated profile.');

        const updatedProfile = data.profile;
        appData.staffDirectory = appData.staffDirectory.map(item =>
            String(item.staff_id) === String(updatedProfile.staff_id)
                ? {
                    ...item,
                    name: updatedProfile.full_name,
                    email: updatedProfile.email || '',
                    role: updatedProfile.role,
                    status: updatedProfile.status,
                    specialty: updatedProfile.specialization || '',
                    has_auth_account: updatedProfile.has_auth_account
                }
                : item
        );
        updateSignedInProfileAfterStaffEdit(updatedProfile);
        renderStaffDirectory();
        closeStaffProfileEditor();
        showToast('Staff profile saved successfully.');
    } catch (error) {
        console.error('Could not save staff profile:', error);
        showStaffProfileEditorError(error.message || 'Could not save this staff profile.');
    } finally {
        saveButton.disabled = false;
    }
}

async function refreshManagedStaffDirectory() {
    await fetchManagedStaffDirectory();
    renderStaffDirectory();
}

async function submitStaffAccountForm(event) {
    event.preventDefault();
    if (!event.currentTarget.checkValidity()) {
        event.currentTarget.reportValidity();
        return;
    }
    const passwordInput = document.getElementById('staff-account-password');
    const password = passwordInput.value;
    if (staffAccountMode === 'reset') {
        const requirements = setStaffAccountPasswordRequirements(password);
        if (!Object.values(requirements).every(Boolean)) {
            showStaffAccountMessage('Meet every temporary password requirement before continuing.');
            return;
        }
    }

    const submitButton = document.getElementById('staff-account-submit');
    submitButton.disabled = true;
    const originalLabel = staffAccountMode === 'reset' ? 'Reset Password' : 'Create Account';
    submitButton.textContent = staffAccountMode === 'reset' ? 'Resetting...' : 'Creating...';
    showStaffAccountMessage('');

    try {
        let response;
        if (staffAccountMode === 'reset') {
            response = await callAdminProfiles({
                action: 'reset-password',
                staffId: String(staffAccountTargetId),
                temporaryPassword: password
            });
        } else {
            const requestId = staffAccountRequestId ||
                (window.crypto?.randomUUID ? window.crypto.randomUUID() : null);
            if (!requestId) throw new Error('Secure account request IDs are not available in this browser.');
            staffAccountRequestId = requestId;
            response = await callAdminProfiles({
                action: 'create',
                requestId,
                fullName: document.getElementById('staff-account-name').value.trim(),
                email: document.getElementById('staff-account-email').value.trim(),
                role: document.getElementById('staff-account-role').value,
                specialization: document.getElementById('staff-account-specialization').value.trim()
            });
        }

        passwordInput.value = '';
        staffAccountTemporaryPassword = '';
        staffAccountRequestId = null;
        closeStaffAccountModal();
        await refreshManagedStaffDirectory();
        showToast(staffAccountMode === 'reset'
            ? 'Temporary password reset. The staff member must change it at next sign-in.'
            : response?.confirmationEmailSent
                ? 'Staff account created. A secure setup link was sent to the staff email.'
                : 'Staff account created.');
    } catch (error) {
        if (error.accountCreated) {
            showStaffAccountMessage(`${error.message} The account exists but remains unconfirmed.`);
        } else {
            showStaffAccountMessage(error.message || 'Could not save this staff account.');
        }
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = originalLabel;
    }
}

async function handleStaffAccountStatusAction(action, staffId) {
    const staff = appData.staffDirectory.find(
        item => String(item.staff_id) === String(staffId)
    );
    if (!staff) {
        showToast('Could not find this staff account.');
        return;
    }

    try {
        let response;
        try {
            response = await callAdminProfiles({ action, staffId });
        } catch (error) {
            if (action !== 'deactivate' || !error.confirmationRequired) throw error;
            const count = error.upcomingAppointmentCount;
            const warning = count === 1
                ? 'This doctor has 1 upcoming appointment. It will remain unchanged. Deactivate this account?'
                : `This doctor has ${count} upcoming appointments. They will remain unchanged. Deactivate this account?`;
            if (!window.confirm(warning)) return;
            response = await callAdminProfiles({
                action,
                staffId,
                confirmUpcomingAppointments: true
            });
        }
        await refreshManagedStaffDirectory();
        showToast(response?.profile?.status === 'inactive'
            ? 'Staff account deactivated.'
            : 'Staff account reactivated.');
    } catch (error) {
        showToast(error.message || 'Could not update this staff account.');
    }
}

function initializeStaffAccountControls() {
    const modal = document.getElementById('staff-account-modal');
    const form = document.getElementById('staff-account-form');
    if (!modal || !form) return;

    const addButton = document.getElementById('add-staff-account-button');
    addButton?.addEventListener('click', () => openStaffAccountModal());
    document.getElementById('staff-account-close')
        ?.addEventListener('click', closeStaffAccountModal);
    document.getElementById('staff-account-cancel')
        ?.addEventListener('click', closeStaffAccountModal);
    modal.addEventListener('click', event => {
        if (event.target === modal) closeStaffAccountModal();
    });
    document.getElementById('staff-account-role')?.addEventListener('change', event => {
        const visible = event.target.value === 'doctor';
        const field = document.getElementById('staff-account-specialization-field');
        const input = document.getElementById('staff-account-specialization');
        field.hidden = !visible;
        input.disabled = !visible;
        if (!visible) input.value = '';
    });
    document.getElementById('staff-account-password')?.addEventListener('input', event => {
        staffAccountTemporaryPassword = event.target.value;
        setStaffAccountPasswordRequirements(event.target.value);
        showStaffAccountMessage('');
    });
    document.getElementById('staff-account-password-toggle')
        ?.addEventListener('click', event => {
            const input = document.getElementById('staff-account-password');
            const visible = input.type === 'password';
            input.type = visible ? 'text' : 'password';
            event.currentTarget.textContent = visible ? 'Hide' : 'Show';
            event.currentTarget.setAttribute(
                'aria-label',
                `${visible ? 'Hide' : 'Show'} temporary password`
            );
        });
    form.addEventListener('submit', submitStaffAccountForm);
}

function initializeStaffDirectoryControls() {
    const searchInput = document.getElementById('staff-search-input');
    const filterToggle = document.getElementById('staff-filter-toggle');
    const filterPanel = document.getElementById('staff-filter-panel');
    const container = document.getElementById('staff-grid-container');
    const dialog = document.getElementById('staff-schedule-dialog');
    const editorDialog = document.getElementById('staff-schedule-editor');
    const editorForm = document.getElementById('staff-schedule-editor-form');
    const profileModal = document.getElementById('staff-profile-modal');
    const profileForm = document.getElementById('staff-profile-form');
    if (!searchInput || !filterToggle || !filterPanel || !container) return;

    searchInput.addEventListener('input', renderStaffDirectory);
    filterToggle.addEventListener('click', () => {
        filterPanel.hidden = !filterPanel.hidden;
        filterToggle.setAttribute('aria-expanded', String(!filterPanel.hidden));
    });
    filterPanel.addEventListener('click', event => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.dataset.staffRoleFilter) {
            staffDirectoryFilters.role = button.dataset.staffRoleFilter;
            filterPanel.querySelectorAll('[data-staff-role-filter]').forEach(option => {
                const selected = option === button;
                option.classList.toggle('is-selected', selected);
                option.setAttribute('aria-pressed', String(selected));
            });
        } else if (button.dataset.staffStatusFilter) {
            staffDirectoryFilters.status = button.dataset.staffStatusFilter;
            filterPanel.querySelectorAll('[data-staff-status-filter]').forEach(option => {
                const selected = option === button;
                option.classList.toggle('is-selected', selected);
                option.setAttribute('aria-pressed', String(selected));
            });
        }
        renderStaffDirectory();
    });
    container.addEventListener('click', event => {
        const scheduleButton = event.target.closest('[data-view-schedule]');
        if (scheduleButton) {
            showStaffSchedule(scheduleButton.dataset.viewSchedule);
            return;
        }
        const profileButton = event.target.closest('[data-edit-staff-profile]');
        if (profileButton) {
            openStaffProfileEditor(profileButton.dataset.editStaffProfile);
            return;
        }
        const resetButton = event.target.closest('[data-reset-staff-password]');
        if (resetButton) {
            openStaffAccountModal('reset', resetButton.dataset.resetStaffPassword);
            return;
        }
        const statusButton = event.target.closest('[data-staff-status-action]');
        if (statusButton) {
            handleStaffAccountStatusAction(
                statusButton.dataset.staffStatusAction,
                statusButton.dataset.staffId
            );
        }
    });
    initializeStaffAccountControls();
    document.getElementById('staff-schedule-close')?.addEventListener('click', closeStaffSchedule);
    document.getElementById('staff-schedule-edit')?.addEventListener('click', event => {
        const staffId = event.currentTarget.dataset.staffId;
        closeStaffSchedule();
        openStaffScheduleEditor(staffId);
    });
    dialog?.addEventListener('click', event => {
        if (event.target === dialog) closeStaffSchedule();
    });
    document.getElementById('staff-profile-close')
        ?.addEventListener('click', closeStaffProfileEditor);
    document.getElementById('staff-profile-cancel')
        ?.addEventListener('click', closeStaffProfileEditor);
    profileForm?.addEventListener('submit', saveStaffProfileEditor);
    profileModal?.addEventListener('click', event => {
        if (event.target === profileModal) closeStaffProfileEditor();
    });
    document.getElementById('staff-schedule-editor-close')?.addEventListener('click', closeStaffScheduleEditor);
    document.getElementById('staff-schedule-editor-cancel')?.addEventListener('click', () => {
        editorForm.hidden = true;
        activeStaffEditingAvailabilityId = null;
        clearStaffScheduleEditorMessages();
    });
    document.getElementById('staff-schedule-add-entry')?.addEventListener('click', () => {
        setStaffAvailabilityEditorForm();
    });
    document.getElementById('staff-schedule-editor-list')?.addEventListener('click', event => {
        const editButton = event.target.closest('[data-edit-availability]');
        if (editButton) {
            const row = appData.staffAvailability.find(item =>
                String(item.availability_id) === editButton.dataset.editAvailability &&
                String(item.staff_id) === String(activeStaffScheduleEditorId)
            );
            if (row) setStaffAvailabilityEditorForm({ availabilityId: row.availability_id, row });
            return;
        }
        const deleteButton = event.target.closest('[data-delete-availability]');
        if (deleteButton) deleteStaffAvailability(deleteButton.dataset.deleteAvailability);
    });
    editorForm?.addEventListener('submit', saveStaffAvailability);
    editorDialog?.addEventListener('click', event => {
        if (event.target === editorDialog) closeStaffScheduleEditor();
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        closeStaffSchedule();
        closeStaffScheduleEditor();
        closeStaffProfileEditor();
        closeStaffAccountModal();
    });
}

function getPatientAge(dateOfBirth) {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateOfBirth || ''));
    if (!match) return null;

    const birthYear = Number(match[1]);
    const birthMonth = Number(match[2]) - 1;
    const birthDay = Number(match[3]);
    const birthDate = new Date(birthYear, birthMonth, birthDay);
    if (
        birthDate.getFullYear() !== birthYear ||
        birthDate.getMonth() !== birthMonth ||
        birthDate.getDate() !== birthDay
    ) return null;

    const today = new Date();
    let age = today.getFullYear() - birthYear;
    if (
        today.getMonth() < birthMonth ||
        (today.getMonth() === birthMonth && today.getDate() < birthDay)
    ) age--;

    return age >= 0 ? age : null;
}

function renderPatientsTable() {
    const tbody = document.getElementById('patients-table-body');
    const searchVal = (document.getElementById('patient-search-input')?.value || '').toLowerCase();
    if (!tbody) return;

    if (appData.patientsError) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-rose-600">Could not load patient records: ${escapeHtml(appData.patientsError)}</td></tr>`;
        return;
    }

    if (appData.patientsLoading && !appData.patients.length) {
        tbody.innerHTML = '<tr><td colspan="6" class="p-6 text-center text-slate-500">Loading patient records...</td></tr>';
        return;
    }

    const filtered = appData.patients.filter(p => 
        [p.full_name, p.email, p.contact_number].some(value =>
            String(value || '').toLowerCase().includes(searchVal)
        )
    );

    if (!filtered.length) {
        tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-slate-500">${searchVal ? 'No matching patients found.' : 'No patient records found.'}</td></tr>`;
        return;
    }

    tbody.innerHTML = filtered.map(p => {
        const index = appData.patients.indexOf(p);
        const age = getPatientAge(p.date_of_birth);
        return `
            <tr class="hover:bg-slate-50/80 transition">
                <td class="p-4 font-bold text-slate-800">${displayValue(p.full_name)}</td>
                <td class="p-4">
                    <p class="font-medium text-slate-700">${displayValue(p.contact_number)}</p>
                    <p class="text-slate-400 text-[11px]">${displayValue(p.email)}</p>
                </td>
                <td class="p-4 font-medium">${age === null ? '—' : `${age} Yrs`} / ${displayValue(p.sex)}</td>
                <td class="p-4"><span class="px-2 py-0.5 bg-brand-50 text-brand-700 font-bold rounded-lg">${displayValue(p.blood_group)}</span></td>
                <td class="p-4 text-slate-500 font-medium">${displayValue(p.last_visit)}</td>
                <td class="p-4 text-right">
                    <button type="button" onclick="openPatientDetails(${index})" class="px-3 py-1 bg-brand-50 hover:bg-brand-100 text-brand-700 font-semibold rounded-xl text-[11px] transition">
                        View Details
                    </button>
                    ${canManagePatients() ? `
                    <button type="button" onclick="openEditPatient(${index})" class="px-3 py-1 ml-1 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-xl text-[11px] transition" aria-label="Edit ${escapeHtml(p.full_name)}">
                        Edit
                    </button>
                    <button type="button" onclick="deletePatient(${index})" class="px-3 py-1 ml-1 bg-rose-50 hover:bg-rose-100 text-rose-700 font-semibold rounded-xl text-[11px] transition" aria-label="Delete ${escapeHtml(p.full_name)}">
                        Delete
                    </button>
                    ` : ''}
                </td>
            </tr>
        `;
    }).join('');
}

function openPatientDetails(index) {
    const patient = appData.patients[index];
    if (!patient) return;
    const age = getPatientAge(patient.date_of_birth);

    const details = [
        ['Full Name', patient.full_name],
        ['Date of Birth', patient.date_of_birth],
        ['Age', age === null ? null : `${age} years`],
        ['Sex', patient.sex],
        ['Contact Number', patient.contact_number],
        ['Email', patient.email],
        ['Address', patient.address],
        ['Allergies', patient.allergies],
        ['Medical History', patient.medical_history],
        ['Blood Group', patient.blood_group],
        ['Last Visit', patient.last_visit],
        ['Status', patient.status]
    ];
    const content = document.getElementById('patient-details-content');
    if (!content) return;

    content.innerHTML = details.map(([label, value]) => `
        <div class="rounded-xl bg-slate-50 p-3">
            <dt class="text-[11px] font-semibold text-slate-500">${escapeHtml(label)}</dt>
            <dd class="mt-1 break-words text-sm text-slate-800">${displayValue(value)}</dd>
        </div>
    `).join('');
    document.getElementById('patient-details-title').textContent = patient.full_name || 'Patient Details';
    document.getElementById('modal-patient-details')?.classList.remove('hidden');
}

function openAddPatientModal() {
    if (!canManagePatients()) {
        showToast('Only admins and clinic staff can manage patient records.');
        return;
    }

    const form = document.getElementById('patient-form');
    form?.reset();
    document.getElementById('patient-id').value = '';
    document.getElementById('patient-modal-title').textContent = 'Add New Patient Record';
    document.getElementById('patient-submit-button').textContent = 'Save Record';
    clearPatientValidation();
    document.getElementById('modal-add-patient')?.classList.remove('hidden');
}

function openEditPatient(index) {
    if (!canManagePatients()) {
        showToast('Only admins and clinic staff can manage patient records.');
        return;
    }

    const patient = appData.patients[index];
    if (!patient) return;

    document.getElementById('patient-id').value = patient.id;
    document.getElementById('patient-name').value = patient.full_name || '';
    document.getElementById('patient-date-of-birth').value = patient.date_of_birth || '';
    document.getElementById('patient-gender').value = patient.sex || '';
    document.getElementById('patient-phone').value = patient.contact_number || '';
    document.getElementById('patient-email').value = patient.email || '';
    document.getElementById('patient-address').value = patient.address || '';
    document.getElementById('patient-allergies').value = patient.allergies || '';
    document.getElementById('patient-medical-history').value = patient.medical_history || '';
    document.getElementById('patient-last-visit').value = patient.last_visit || '';
    document.getElementById('patient-status').value = patient.status || 'active';
    document.getElementById('patient-blood').value = patient.blood_group || '';
    document.getElementById('patient-modal-title').textContent = 'Edit Patient Record';
    document.getElementById('patient-submit-button').textContent = 'Save Changes';
    clearPatientValidation();
    document.getElementById('modal-add-patient')?.classList.remove('hidden');
}

function clearPatientValidation() {
    ['patient-name', 'patient-phone', 'patient-email'].forEach(fieldId => {
        const input = document.getElementById(fieldId);
        const error = document.getElementById(`${fieldId}-error`);
        if (input) input.removeAttribute('aria-invalid');
        if (error) {
            error.textContent = '';
            error.classList.add('hidden');
        }
    });
}

function validatePatientField(fieldId) {
    const input = document.getElementById(fieldId);
    const error = document.getElementById(`${fieldId}-error`);
    if (!input || !error) return true;

    let message = '';
    if (fieldId === 'patient-name' && !input.value.trim()) {
        message = "Please enter the patient's full name.";
    } else if (fieldId === 'patient-phone' && !input.value.trim()) {
        message = 'Please enter a contact number.';
    } else if (fieldId === 'patient-email' && input.value && !input.validity.valid) {
        message = 'Please enter a valid email address.';
    }

    input.toggleAttribute('aria-invalid', Boolean(message));
    error.textContent = message;
    error.classList.toggle('hidden', !message);
    return !message;
}

async function handleSavePatient(event) {
    event.preventDefault();
    if (!canManagePatients()) {
        showToast('Only admins and clinic staff can manage patient records.');
        return;
    }

    const fieldsValid = ['patient-name', 'patient-phone', 'patient-email']
        .map(validatePatientField)
        .every(Boolean);
    if (!fieldsValid) return;

    const form = event.currentTarget;
    const formData = new FormData(form);
    const patient = {
        full_name: String(formData.get('full_name') || '').trim(),
        date_of_birth: formData.get('date_of_birth') || null,
        sex: formData.get('sex') || null,
        contact_number: String(formData.get('contact_number') || '').trim(),
        email: String(formData.get('email') || '').trim() || null,
        address: String(formData.get('address') || '').trim() || null,
        allergies: String(formData.get('allergies') || '').trim() || null,
        medical_history: String(formData.get('medical_history') || '').trim() || null,
        last_visit: formData.get('last_visit') || null,
        status: formData.get('status'),
        blood_group: formData.get('blood_group') || null
    };
    const patientId = document.getElementById('patient-id').value;
    const submitButton = document.getElementById('patient-submit-button');
    submitButton.disabled = true;
    submitButton.textContent = 'Saving...';

    try {
        const savedPatient = patientId
            ? await updatePatientRecord(patientId, patient)
            : await registerPatient(patient);
        const existingIndex = appData.patients.findIndex(item => String(item.id) === String(savedPatient.id));
        if (existingIndex < 0) appData.patients.unshift(savedPatient);
        else appData.patients[existingIndex] = savedPatient;
        appData.patientsError = '';
        form.reset();
        document.getElementById('patient-id').value = '';
        closeModal('modal-add-patient');
        renderPatientsTable();
        renderDashboardMetrics();
        showToast(patientId ? 'Patient record updated.' : `Added new patient: ${patient.full_name}`);
    } catch (error) {
        console.error('Could not save patient record:', error);
        showToast(error.message || 'Could not save patient record.');
    } finally {
        submitButton.disabled = false;
        submitButton.textContent = patientId ? 'Save Changes' : 'Save Record';
    }
}

async function deletePatient(index) {
    if (!canManagePatients()) {
        showToast('Only admins and clinic staff can manage patient records.');
        return;
    }

    const patient = appData.patients[index];
    if (!patient) return;
    if (!window.confirm(`Delete the patient record for ${patient.full_name}?`)) return;

    try {
        await deletePatientRecord(patient.id);
        appData.patients.splice(index, 1);
        renderPatientsTable();
        renderDashboardMetrics();
        showToast(`Deleted patient record for ${patient.full_name}.`);
    } catch (error) {
        console.error('Could not delete patient record:', error);
        showToast(error.message || 'Could not delete patient record.');
    }
}

function renderDashboardMetrics() {
    const totalAppointments = document.getElementById('dashboard-total-appointments');
    const totalPatients = document.getElementById('dashboard-total-patients');
    const totalInquiries = document.getElementById('dashboard-total-inquiries');
    const pendingAppointments = document.getElementById('dashboard-pending-appointments');
    const appointmentsNeedingOutcome = document.getElementById('dashboard-appointments-needing-outcome');
    const activeDoctors = document.getElementById('dashboard-active-doctors');

    if (totalAppointments) {
        totalAppointments.textContent = appData.appointmentsError ? '—' : appData.appointmentsTotal.toLocaleString();
    }
    if (totalPatients) totalPatients.textContent = appData.patients.length.toLocaleString();
    if (totalInquiries) totalInquiries.textContent = appData.inquiries.length.toLocaleString();
    if (pendingAppointments) {
        const count = getPendingAppointmentCount();
        pendingAppointments.textContent = appData.appointmentsError ? '—' : count.toLocaleString();
    }
    if (appointmentsNeedingOutcome) {
        appointmentsNeedingOutcome.textContent = appData.appointmentsError
            ? '—'
            : getAppointmentsNeedingOutcomeCount().toLocaleString();
    }
    if (activeDoctors) activeDoctors.textContent = appData.doctorsError ? '—' : appData.doctors.length.toLocaleString();
    renderWeeklyTrafficChart();
    renderReportMetrics();
    renderAppointmentReportResults();
}

function getPendingAppointmentCount(appointments = appData.appointments) {
    return appointments.filter(isPendingAppointment).length;
}

function isPendingAppointment(appointment) {
    const closedStatuses = ['Completed', 'Cancelled', 'No-show'];
    return !closedStatuses.includes(normalizeAppointmentStatus(appointment.status));
}

function getAppointmentsNeedingOutcomeCount(appointments = appData.appointments) {
    return appointments.filter(appointment =>
        normalizeAppointmentStatus(appointment.status) === 'Needs Review'
    ).length;
}

function getReportDateKey(value) {
    const text = String(value || '').trim();
    const match = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
        const year = Number(match[1]);
        const month = Number(match[2]);
        const day = Number(match[3]);
        const parsed = new Date(year, month - 1, day);
        if (parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day) {
            return `${match[1]}-${match[2]}-${match[3]}`;
        }
        return '';
    }

    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? '' : dateKey(parsed);
}

function getReportDateRangeForPreset(preset, referenceDate = new Date(), customFrom = '', customTo = '') {
    const today = new Date(referenceDate.getFullYear(), referenceDate.getMonth(), referenceDate.getDate());
    const todayKey = dateKey(today);
    if (preset === 'today') return { from: todayKey, to: todayKey };
    if (preset === 'this_week') {
        const start = new Date(today);
        start.setDate(today.getDate() - ((today.getDay() + 6) % 7));
        const end = new Date(start);
        end.setDate(start.getDate() + 6);
        return { from: dateKey(start), to: dateKey(end) };
    }
    if (preset === 'this_year') {
        return { from: `${today.getFullYear()}-01-01`, to: `${today.getFullYear()}-12-31` };
    }
    if (preset === 'custom') {
        const fromValue = String(customFrom || '').trim();
        const toValue = String(customTo || '').trim();
        const from = /^\d{4}-\d{2}-\d{2}$/.test(fromValue) ? getReportDateKey(fromValue) : '';
        const to = /^\d{4}-\d{2}-\d{2}$/.test(toValue) ? getReportDateKey(toValue) : '';
        return from && to && from <= to ? { from, to } : null;
    }
    return {
        from: dateKey(new Date(today.getFullYear(), today.getMonth(), 1)),
        to: dateKey(new Date(today.getFullYear(), today.getMonth() + 1, 0))
    };
}

function getReportAppointments(appointments = appData.appointments) {
    if (!activeReportDateRange || reportDateRangeError) return [];
    const { from, to } = activeReportDateRange;
    return appointments.filter(appointment => {
        const appointmentDate = getReportDateKey(appointment.date);
        return appointmentDate && appointmentDate >= from && appointmentDate <= to;
    });
}

function getReportAppointmentHref(status) {
    if (
        !['pending', 'needs-outcome'].includes(status) ||
        !activeReportDateRange ||
        reportDateRangeError
    ) {
        return 'appointments.html';
    }

    const params = new URLSearchParams({
        report_status: status,
        from: activeReportDateRange.from,
        to: activeReportDateRange.to
    });
    return `appointments.html?${params.toString()}`;
}

function getUniquePatientRecordCount(patients = appData.patients) {
    return new Set(patients
        .map(patient => patient.id)
        .filter(id => id !== undefined && id !== null && String(id).trim() !== '')
        .map(String)).size;
}

function getActiveDoctorCount(doctors = appData.doctors) {
    return doctors.filter(doctor => String(doctor.status || '').trim().toLowerCase() === 'active').length;
}

function initializeReportDateFilters() {
    const select = document.getElementById('report-date-range');
    const customRange = document.getElementById('report-custom-range');
    const fromInput = document.getElementById('report-range-from');
    const toInput = document.getElementById('report-range-to');
    const rangeStatus = document.getElementById('report-date-range-status');
    if (!select) return;

    const updateStatus = message => {
        if (rangeStatus) rangeStatus.textContent = message;
    };
    const renderForRange = () => {
        renderReportMetrics();
    };
    const applyCustomRange = () => {
        activeReportDateRange = getReportDateRangeForPreset('custom', new Date(), fromInput?.value || '', toInput?.value || '');
        if (!activeReportDateRange) {
            reportDateRangeError = fromInput?.value && toInput?.value
                ? 'Choose a valid date range with the start date on or before the end date.'
                : 'Choose both a start and end date to view this range.';
            updateStatus(reportDateRangeError);
        } else {
            reportDateRangeError = '';
            updateStatus('');
        }
        renderForRange();
    };
    const applyPreset = () => {
        if (customRange) customRange.hidden = select.value !== 'custom';
        if (select.value === 'custom') {
            applyCustomRange();
            return;
        }
        activeReportDateRange = getReportDateRangeForPreset(select.value);
        reportDateRangeError = '';
        updateStatus('');
        renderForRange();
    };

    if (!select.dataset.reportDateFilterInitialized) {
        select.addEventListener('change', applyPreset);
        fromInput?.addEventListener('change', applyCustomRange);
        toInput?.addEventListener('change', applyCustomRange);
        select.dataset.reportDateFilterInitialized = 'true';
    }
    activeReportDateRange = getReportDateRangeForPreset(select.value || 'this_month');
    if (customRange) customRange.hidden = select.value !== 'custom';
    if (select.value === 'custom') applyCustomRange();
}

function renderReportMetrics() {
    const totalAppointments = document.getElementById('report-total-appointments');
    const completedAppointments = document.getElementById('report-completed-appointments');
    const totalPatients = document.getElementById('report-total-patients');
    const pendingAppointments = document.getElementById('report-pending-appointments');
    const appointmentsNeedingOutcome = document.getElementById('report-appointments-needing-outcome');
    const activeDoctors = document.getElementById('report-active-doctors');
    const appointments = getReportAppointments();
    const completedCount = appointments.filter(appointment =>
        normalizeAppointmentStatus(appointment.status) === 'Completed'
    ).length;
    const pendingCount = getPendingAppointmentCount(appointments);
    const invalidRange = Boolean(reportDateRangeError);

    if (totalAppointments) totalAppointments.textContent = appData.appointmentsError || invalidRange ? '—' : appointments.length.toLocaleString();
    if (completedAppointments) completedAppointments.textContent = appData.appointmentsError || invalidRange ? '—' : completedCount.toLocaleString();
    if (totalPatients) totalPatients.textContent = appData.patientsError ? '—' : getUniquePatientRecordCount().toLocaleString();
    if (pendingAppointments) pendingAppointments.textContent = appData.appointmentsError || invalidRange ? '—' : pendingCount.toLocaleString();
    if (appointmentsNeedingOutcome) {
        appointmentsNeedingOutcome.textContent = appData.appointmentsError || invalidRange
            ? '—'
            : getAppointmentsNeedingOutcomeCount(appointments).toLocaleString();
    }
    if (activeDoctors) activeDoctors.textContent = appData.doctorsError ? '—' : getActiveDoctorCount().toLocaleString();
    document.querySelectorAll('[data-report-appointments-link]').forEach(link => {
        link.href = getReportAppointmentHref(link.dataset.reportAppointmentsLink);
    });
    renderAppointmentsByServiceChart();
    renderAppointmentsByStatusChart();
    renderMonthlyPatientTrafficChart();
}

function renderAppointmentsByServiceChart() {
    const canvas = document.getElementById('servicesChart');
    const status = document.getElementById('services-chart-empty');
    if (!canvas || !status) return;

    const showStatus = message => {
        const existingChart = typeof Chart === 'undefined' ? null : Chart.getChart(canvas);
        if (existingChart) existingChart.destroy();
        canvas.hidden = true;
        status.textContent = message;
        status.hidden = false;
    };

    if (appData.appointmentsError) {
        showStatus('Appointment data could not be loaded.');
        return;
    }
    if (reportDateRangeError) {
        showStatus('Select a valid date range to view appointments by service.');
        return;
    }
    if (typeof Chart === 'undefined') {
        showStatus('Appointments by service is unavailable right now.');
        console.error('Chart.js is not available; appointments by service could not be rendered.');
        return;
    }

    const services = new Map();
    getReportAppointments().forEach(appointment => {
        const service = String(appointment.service || '').trim() || 'Unspecified';
        services.set(service, (services.get(service) || 0) + 1);
    });
    if (!services.size) {
        showStatus('No appointments in the selected date range.');
        return;
    }

    canvas.hidden = false;
    status.hidden = true;
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();
    const sortedServices = [...services.entries()].sort((first, second) => second[1] - first[1]);
    new Chart(canvas, {
        type: 'bar',
        data: {
            labels: sortedServices.map(([service]) => service),
            datasets: [{
                label: 'Appointments',
                data: sortedServices.map(([, count]) => count),
                backgroundColor: '#3b82f6',
                borderRadius: 8
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: context => `${context.label}: ${context.parsed.y} appointment${context.parsed.y === 1 ? '' : 's'}`
                    }
                }
            },
            scales: {
                x: { ticks: { autoSkip: true, maxRotation: 45, minRotation: 0 } },
                y: {
                    beginAtZero: true,
                    ticks: { precision: 0 },
                    title: { display: true, text: 'Appointments' }
                }
            }
        }
    });
}

function renderAppointmentsByStatusChart() {
    const canvas = document.getElementById('appointment-status-chart');
    const status = document.getElementById('appointment-status-chart-empty');
    const legend = document.getElementById('appointment-status-legend');
    if (!canvas || !status || !legend) return;

    const showStatus = message => {
        const existingChart = typeof Chart === 'undefined' ? null : Chart.getChart(canvas);
        if (existingChart) existingChart.destroy();
        canvas.hidden = true;
        status.textContent = message;
        status.hidden = false;
        legend.replaceChildren();
    };

    if (appData.appointmentsError) {
        showStatus('Appointment data could not be loaded.');
        return;
    }
    if (reportDateRangeError) {
        showStatus('Select a valid date range to view appointments by status.');
        return;
    }
    if (typeof Chart === 'undefined') {
        showStatus('Appointments by status is unavailable right now.');
        console.error('Chart.js is not available; appointments by status could not be rendered.');
        return;
    }

    const appointments = getReportAppointments();
    const categories = [
        { label: 'Completed', color: '#10b981', count: appointments.filter(item => normalizeAppointmentStatus(item.status) === 'Completed').length },
        { label: 'Pending', color: '#3b82f6', count: getPendingAppointmentCount(appointments) },
        { label: 'Cancelled', color: '#f59e0b', count: appointments.filter(item => normalizeAppointmentStatus(item.status) === 'Cancelled').length },
        { label: 'No-show', color: '#ef4444', count: appointments.filter(item => normalizeAppointmentStatus(item.status) === 'No-show').length }
    ];
    const total = categories.reduce((sum, item) => sum + item.count, 0);
    if (!total) {
        showStatus('No appointments in the selected date range.');
        return;
    }

    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();
    canvas.hidden = false;
    status.hidden = true;
    legend.innerHTML = categories.map(item => {
        const percent = ((item.count / total) * 100).toFixed(1);
        return `<li><span class="report-status-swatch" style="background-color:${item.color}"></span><span>${item.label}<strong>${item.count.toLocaleString()}</strong><small>${percent}% of appointments</small></span></li>`;
    }).join('');
    new Chart(canvas, {
        type: 'doughnut',
        data: {
            labels: categories.map(item => item.label),
            datasets: [{
                data: categories.map(item => item.count),
                backgroundColor: categories.map(item => item.color),
                borderColor: '#ffffff',
                borderWidth: 3,
                hoverOffset: 5
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: '66%',
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: context => {
                            const count = context.parsed;
                            const percent = total ? ((count / total) * 100).toFixed(1) : '0.0';
                            return `${context.label}: ${count} (${percent}%)`;
                        }
                    }
                }
            }
        }
    });
}

function getMonthlyPatientTraffic(appointments, dateRange) {
    if (!dateRange || dateRange.from > dateRange.to) return [];
    const firstDate = new Date(`${dateRange.from}T00:00:00`);
    const lastDate = new Date(`${dateRange.to}T00:00:00`);
    const months = [];
    for (let date = new Date(firstDate.getFullYear(), firstDate.getMonth(), 1);
        date <= lastDate;
        date.setMonth(date.getMonth() + 1)) {
        const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
        months.push({
            key,
            label: date.toLocaleDateString(undefined, { month: 'short', year: 'numeric' }),
            patients: new Set()
        });
    }
    const monthCounts = new Map(months.map(month => [month.key, month]));
    appointments.forEach(appointment => {
        const appointmentDate = getReportDateKey(appointment.date);
        const patientId = appointment.patient_id;
        if (!appointmentDate || appointmentDate < dateRange.from || appointmentDate > dateRange.to ||
            patientId === undefined || patientId === null || String(patientId).trim() === '') return;
        monthCounts.get(appointmentDate.slice(0, 7))?.patients.add(String(patientId));
    });
    return months.map(month => ({ label: month.label, patients: month.patients.size }));
}

function renderMonthlyPatientTrafficChart() {
    const canvas = document.getElementById('patient-traffic-chart');
    const status = document.getElementById('patient-traffic-chart-status');
    if (!canvas || !status) return;

    const showStatus = message => {
        const existingChart = typeof Chart === 'undefined' ? null : Chart.getChart(canvas);
        if (existingChart) existingChart.destroy();
        canvas.hidden = true;
        status.textContent = message;
        status.hidden = false;
    };

    if (appData.appointmentsError) {
        showStatus('Appointment data could not be loaded.');
        return;
    }
    if (reportDateRangeError) {
        showStatus('Select a valid date range to view patient traffic.');
        return;
    }
    if (typeof Chart === 'undefined') {
        showStatus('Monthly patient traffic is unavailable right now.');
        console.error('Chart.js is not available; monthly patient traffic could not be rendered.');
        return;
    }

    const months = getMonthlyPatientTraffic(getReportAppointments(), activeReportDateRange);
    if (!months.some(month => month.patients > 0)) {
        showStatus('No patient traffic in the selected date range.');
        return;
    }

    canvas.hidden = false;
    status.textContent = '';
    status.hidden = true;
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();
    new Chart(canvas, {
        type: 'line',
        data: {
            labels: months.map(month => month.label),
            datasets: [{
                label: 'Unique patients',
                data: months.map(month => month.patients),
                borderColor: '#2563eb',
                backgroundColor: 'rgba(37, 99, 235, .12)',
                fill: true,
                tension: .3,
                pointRadius: 3,
                pointHoverRadius: 5
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { intersect: false, mode: 'index' },
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        label: context => `${context.parsed.y} unique patient${context.parsed.y === 1 ? '' : 's'}`
                    }
                }
            },
            scales: {
                x: { ticks: { autoSkip: true, maxRotation: 0 } },
                y: {
                    beginAtZero: true,
                    ticks: { precision: 0 },
                    title: { display: true, text: 'Unique patients' }
                }
            }
        }
    });
}

function renderWeeklyTrafficChart() {
    const canvas = document.getElementById('dashboardChart');
    if (!canvas) return;
    const status = document.getElementById('dashboard-chart-status');
    if (appData.appointmentsError) {
        const existingChart = typeof Chart === 'undefined' ? null : Chart.getChart(canvas);
        if (existingChart) existingChart.destroy();
        canvas.hidden = true;
        if (status) {
            status.textContent = 'Appointment data could not be loaded.';
            status.classList.remove('hidden');
            status.classList.add('flex');
        }
        console.error('Weekly traffic chart unavailable:', appData.appointmentsError);
        return;
    }
    if (typeof Chart === 'undefined') {
        canvas.hidden = true;
        if (status) {
            status.textContent = 'Weekly chart is unavailable right now.';
            status.classList.remove('hidden');
            status.classList.add('flex');
        }
        console.error('Chart.js is not available; weekly traffic chart could not be rendered.');
        return;
    }
    canvas.hidden = false;
    if (status) {
        status.classList.add('hidden');
        status.classList.remove('flex');
    }

    const today = new Date();
    const weekStart = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const days = Array.from({ length: 7 }, (_, index) => {
        const date = new Date(weekStart);
        date.setDate(weekStart.getDate() + index);
        return date;
    });
    const labels = days.map(date => date.toLocaleDateString(undefined, { weekday: 'short' }));
    const counts = days.map(date => {
        const key = dateKey(date);
        return appData.appointments.filter(appointment => appointment.date === key).length;
    });
    const existingChart = Chart.getChart(canvas);
    if (existingChart) existingChart.destroy();

    new Chart(canvas, {
        type: 'line',
        data: {
            labels,
            datasets: [{
                label: 'Appointments',
                data: counts,
                borderColor: '#2563eb',
                backgroundColor: 'rgba(37, 99, 235, 0.12)',
                fill: true,
                tension: 0.35,
                pointRadius: 4,
                pointHoverRadius: 6
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
                y: {
                    beginAtZero: true,
                    ticks: { precision: 0 }
                }
            }
        }
    });
}

function displayValue(value) {
    return value === null || value === undefined || value === '' ? '—' : escapeHtml(value);
}

function formatInquiryDate(value) {
    if (!value) return 'Date unavailable';
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? 'Date unavailable'
        : date.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
}

function getInquiryReplySubject(inquiry) {
    const subject = String(inquiry.subject || 'Your inquiry to Baby Dudu Docs').trim();
    return /^re:/i.test(subject) ? subject : `Re: ${subject}`;
}

function getFilteredInquiries() {
    const query = inquirySearchTerm.trim().toLowerCase();
    return (Array.isArray(appData.inquiries) ? appData.inquiries : []).filter(inquiry => {
        const responseStatus = String(inquiry.responseStatus || 'unknown').toLowerCase();
        const resolutionStatus = String(inquiry.resolutionStatus || 'unknown').toLowerCase();
        const matchesFilter = inquiryListFilter === 'all' ||
            (inquiryListFilter === 'pending' &&
                responseStatus === 'pending' && resolutionStatus === 'open') ||
            (inquiryListFilter === 'responded' &&
                (responseStatus === 'responded' || resolutionStatus === 'resolved'));
        const searchText = [
            inquiry.patient,
            inquiry.email,
            inquiry.subject,
            inquiry.category,
            inquiry.question
        ].join(' ').toLowerCase();
        return matchesFilter && (!query || searchText.includes(query));
    });
}

function initializeInquiryControls() {
    const detailContainer = document.getElementById('inquiry-detail-container');
    if (inquiryControlsInitialized || !detailContainer) return;
    inquiryControlsInitialized = true;

    const searchInput = document.getElementById('inquiry-search');
    if (searchInput) {
        searchInput.addEventListener('input', () => {
            inquirySearchTerm = searchInput.value;
            renderInquiriesAndFeedback();
        });
    }

    document.querySelectorAll('[data-inquiry-filter]').forEach(button => {
        button.addEventListener('click', () => {
            inquiryListFilter = button.dataset.inquiryFilter || 'all';
            document.querySelectorAll('[data-inquiry-filter]').forEach(filterButton => {
                const active = filterButton === button;
                filterButton.classList.toggle('is-selected', active);
                filterButton.setAttribute('aria-pressed', String(active));
            });
            renderInquiriesAndFeedback();
        });
    });

    const listContainer = document.getElementById('inquiry-list-container');
    if (listContainer) {
        listContainer.addEventListener('click', event => {
            const button = event.target.closest('[data-select-inquiry]');
            if (button) selectInquiry(button.dataset.selectInquiry);
        });
    }

    detailContainer.addEventListener('input', event => {
        if (event.target.id === 'inquiry-reply-message' && selectedInquiryId !== null) {
            inquiryDrafts.set(String(selectedInquiryId), event.target.value);
        }
    });
    detailContainer.addEventListener('submit', event => {
        if (event.target.id !== 'inquiry-reply-form') return;
        event.preventDefault();
        sendInquiryResponse(event.target.dataset.inquiryId);
    });
    detailContainer.addEventListener('click', event => {
        const button = event.target.closest('[data-inquiry-action]');
        if (!button) return;
        const action = button.dataset.inquiryAction;
        if (action === 'back') {
            document.getElementById('section-inquiries')
                ?.classList.remove('inquiry-mobile-detail-open');
        } else if (action === 'cancel') {
            cancelInquiryReply(button.dataset.inquiryId);
        } else if (action === 'resolve') {
            resolveInquiry(button.dataset.inquiryId);
        }
    });
}

function selectInquiry(id) {
    selectedInquiryId = id;
    inquiryComposerFeedback = null;
    renderInquiriesAndFeedback();
    document.getElementById('section-inquiries')
        ?.classList.add('inquiry-mobile-detail-open');
}

function cancelInquiryReply(id) {
    inquiryDrafts.delete(String(id));
    inquiryComposerFeedback = null;
    renderInquiriesAndFeedback();
}

function renderInquiriesAndFeedback() {
    const inqContainer = document.getElementById('inquiry-list-container');
    const inquiryCount = document.getElementById('inquiry-count');
    const detailContainer = document.getElementById('inquiry-detail-container');
    initializeInquiryControls();

    const inquiries = Array.isArray(appData.inquiries) ? appData.inquiries : [];
    if (inquiryCount) {
        inquiryCount.textContent = `${inquiries.length} ${inquiries.length === 1 ? 'Inquiry' : 'Inquiries'}`;
    }

    if (selectedInquiryId !== null &&
        !inquiries.some(inquiry => String(inquiry.id) === String(selectedInquiryId))) {
        selectedInquiryId = null;
    }

    if (inqContainer) {
        const filteredInquiries = getFilteredInquiries();
        if (inquiries.length === 0) {
            inqContainer.innerHTML = '<p class="inquiry-empty">No inquiries available yet.</p>';
        } else if (filteredInquiries.length === 0) {
            inqContainer.innerHTML = '<p class="inquiry-empty">No inquiries match this search or filter.</p>';
        } else {
            inqContainer.innerHTML = filteredInquiries.map(inquiry => {
                const selected = String(inquiry.id) === String(selectedInquiryId);
                const responseStatus = String(inquiry.responseStatus || 'unknown').toLowerCase();
                const resolutionStatus = String(inquiry.resolutionStatus || 'unknown').toLowerCase();
                const preview = String(inquiry.question || '').trim();
                return `
                    <button type="button"
                        class="inquiry-list-item${selected ? ' is-selected' : ''}"
                        data-select-inquiry="${escapeHtml(inquiry.id)}"
                        aria-pressed="${selected}">
                        <span class="inquiry-item-heading">
                            <strong>${escapeHtml(inquiry.patient)}</strong>
                            <time>${escapeHtml(formatInquiryDate(inquiry.createdAt))}</time>
                        </span>
                        <span class="inquiry-item-email">${escapeHtml(inquiry.email || 'No email provided')}</span>
                        <span class="inquiry-item-subject">${escapeHtml(inquiry.subject || inquiry.category || 'General inquiry')}</span>
                        <span class="inquiry-item-preview">${escapeHtml(preview.slice(0, 130))}${preview.length > 130 ? '…' : ''}</span>
                        <span class="inquiry-item-statuses">
                            <span class="inquiry-status-chip ${responseStatus === 'responded' ? 'is-responded' : responseStatus === 'pending' ? 'is-pending' : 'is-unclassified'}">
                                ${responseStatus === 'responded' ? 'Responded' : responseStatus === 'pending' ? 'Pending reply' : 'Response unclassified'}
                            </span>
                            <span class="inquiry-status-chip ${resolutionStatus === 'resolved' ? 'is-resolved' : resolutionStatus === 'open' ? 'is-open' : 'is-unclassified'}">
                                ${resolutionStatus === 'resolved' ? 'Resolved' : resolutionStatus === 'open' ? 'Open' : 'Resolution unclassified'}
                            </span>
                        </span>
                    </button>
                `;
            }).join('');
        }
    }

    if (detailContainer) {
        const selectedInquiry = inquiries.find(
            inquiry => String(inquiry.id) === String(selectedInquiryId)
        );
        detailContainer.innerHTML = selectedInquiry
            ? renderInquiryDetails(selectedInquiry)
            : `<div class="inquiry-detail-placeholder">
                    <span class="inquiry-placeholder-icon"><i data-lucide="mail-open" aria-hidden="true"></i></span>
                    <h2>Select an inquiry</h2>
                    <p>Patient details and the reply composer will appear here.</p>
               </div>`;
    }

    if (window.lucide) lucide.createIcons();
}

function renderInquiryDetails(inquiry) {
    const responseStatus = String(inquiry.responseStatus || 'unknown').toLowerCase();
    const resolutionStatus = String(inquiry.resolutionStatus || 'unknown').toLowerCase();
    const emailSubject = getInquiryReplySubject(inquiry);
    const gmailParams = new URLSearchParams({
        view: 'cm',
        fs: '1',
        to: inquiry.email || '',
        su: emailSubject
    });
    const gmailUrl = `https://mail.google.com/mail/u/0/?${gmailParams.toString()}`;
    const inquiryResponses = appData.inquiryResponses.filter(
        response => String(response.inquiryId) === String(inquiry.id)
    );
    const feedback = inquiryComposerFeedback &&
        String(inquiryComposerFeedback.inquiryId) === String(inquiry.id)
        ? `<p class="inquiry-composer-feedback is-${escapeHtml(inquiryComposerFeedback.type)}" role="status" aria-live="polite">${escapeHtml(inquiryComposerFeedback.message)}</p>`
        : '';
    const historyError = appData.inquiryResponsesError
        ? `<p class="inquiry-history-error">${escapeHtml(appData.inquiryResponsesError)}</p>`
        : '';

    return `
        <div class="inquiry-detail-heading">
            <button type="button" class="inquiry-back-button" data-inquiry-action="back">
                <i data-lucide="arrow-left" aria-hidden="true"></i> Back to inquiries
            </button>
            <div class="inquiry-detail-title-row">
                <div>
                    <p class="inquiry-eyebrow">Patient inquiry</p>
                    <h2>${escapeHtml(inquiry.patient)}</h2>
                    <a href="mailto:${escapeHtml(inquiry.email)}" class="inquiry-detail-email">${escapeHtml(inquiry.email || 'No email provided')}</a>
                </div>
                <div class="inquiry-detail-statuses">
                    <span class="inquiry-status-chip ${responseStatus === 'responded' ? 'is-responded' : responseStatus === 'pending' ? 'is-pending' : 'is-unclassified'}">
                        ${responseStatus === 'responded' ? 'Responded' : responseStatus === 'pending' ? 'Pending reply' : 'Response unclassified'}
                    </span>
                    <span class="inquiry-status-chip ${resolutionStatus === 'resolved' ? 'is-resolved' : resolutionStatus === 'open' ? 'is-open' : 'is-unclassified'}">
                        ${resolutionStatus === 'resolved' ? 'Resolved' : resolutionStatus === 'open' ? 'Open' : 'Resolution unclassified'}
                    </span>
                </div>
            </div>
        </div>

        <div class="inquiry-message-card">
            <dl class="inquiry-metadata-grid">
                <div><dt>Contact number</dt><dd>${displayValue(inquiry.contactNumber)}</dd></div>
                <div><dt>Category</dt><dd>${displayValue(inquiry.category)}</dd></div>
                <div><dt>Submitted</dt><dd>${escapeHtml(formatInquiryDate(inquiry.createdAt))}</dd></div>
                <div><dt>Subject</dt><dd>${displayValue(inquiry.subject)}</dd></div>
            </dl>
            <div class="inquiry-original-message">
                <h3>Original message</h3>
                <p>${escapeHtml(inquiry.question || 'No message provided.')}</p>
            </div>
        </div>

        <section class="inquiry-composer-card" aria-labelledby="inquiry-composer-title">
            <div class="inquiry-section-heading">
                <div>
                    <p class="inquiry-eyebrow">Email response</p>
                    <h3 id="inquiry-composer-title">Compose a reply</h3>
                </div>
                <span class="inquiry-secure-label"><i data-lucide="shield-check" aria-hidden="true"></i> Sent securely via Gmail</span>
            </div>
            <form id="inquiry-reply-form" data-inquiry-id="${escapeHtml(inquiry.id)}" class="inquiry-reply-form">
                <label>
                    <span>To</span>
                    <input type="email" value="${escapeHtml(inquiry.email)}" readonly required aria-label="Email recipient">
                </label>
                <label>
                    <span>Subject</span>
                    <input type="text" value="${escapeHtml(emailSubject)}" readonly>
                </label>
                <label>
                    <span>Message</span>
                    <textarea id="inquiry-reply-message" name="message" rows="6" maxlength="10000" required ${inquirySending ? 'disabled' : ''}
                        placeholder="Write your response to the patient...">${escapeHtml(inquiryDrafts.get(String(inquiry.id)) || '')}</textarea>
                </label>
                ${feedback}
                <div class="inquiry-composer-actions">
                    <button type="button" class="inquiry-action-secondary" data-inquiry-action="cancel" data-inquiry-id="${escapeHtml(inquiry.id)}" ${inquirySending ? 'disabled' : ''}>Cancel</button>
                    <button type="submit" class="inquiry-action-primary" ${!inquiry.email || inquirySending ? 'disabled' : ''}>
                        <i data-lucide="${inquirySending ? 'loader-circle' : 'send'}" class="${inquirySending ? 'animate-spin' : ''}" aria-hidden="true"></i>
                        ${inquirySending ? 'Sending…' : 'Send email'}
                    </button>
                </div>
                ${inquiry.email ? `<a class="inquiry-gmail-fallback" href="${escapeHtml(gmailUrl)}" target="_blank" rel="noopener noreferrer">Open Gmail draft (fallback)</a>` : ''}
            </form>
        </section>

        <section class="inquiry-history-card" aria-labelledby="inquiry-history-title">
            <div class="inquiry-section-heading">
                <div>
                    <p class="inquiry-eyebrow">Communication log</p>
                    <h3 id="inquiry-history-title">Previous replies</h3>
                </div>
                <span class="inquiry-history-count">${inquiryResponses.length}</span>
            </div>
            ${historyError}
            ${inquiryResponses.length
                ? `<div class="inquiry-response-history">${inquiryResponses.map(response => `
                    <article class="inquiry-response-entry">
                        <div class="inquiry-response-meta">
                            <strong>${escapeHtml(response.sender)}</strong>
                            <time>${escapeHtml(formatInquiryDate(response.sentAt))}</time>
                        </div>
                        <p class="inquiry-response-recipient">To ${escapeHtml(response.recipient)}</p>
                        <p class="inquiry-response-body">${escapeHtml(response.body)}</p>
                    </article>
                `).join('')}</div>`
                : `<p class="inquiry-history-empty">No email replies have been recorded for this inquiry.</p>`}
        </section>

        ${resolutionStatus !== 'resolved'
            ? `<button type="button" class="inquiry-resolve-button" data-inquiry-action="resolve" data-inquiry-id="${escapeHtml(inquiry.id)}">Mark inquiry resolved</button>`
            : ''}
    `;
}

function createInquiryRequestId() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
        return window.crypto.randomUUID();
    }
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, character => {
        const random = Math.random() * 16 | 0;
        return (character === 'x' ? random : (random & 0x3 | 0x8)).toString(16);
    });
}

async function getInquirySendErrorDetails(error) {
    const defaultMessage = error?.message || 'Could not send this email. Your reply has been preserved.';
    const response = error?.context;
    if (!response || typeof response.clone !== 'function') {
        return { message: defaultMessage, requiresNewRequestId: false };
    }

    try {
        const payload = await response.clone().json();
        const message = payload?.error || defaultMessage;
        return {
            message,
            requiresNewRequestId: payload?.attemptStatus === 'failed'
        };
    } catch (parseError) {
        console.error('Could not read the email service error response:', parseError);
        return { message: defaultMessage, requiresNewRequestId: false };
    }
}

async function sendInquiryResponse(id) {
    const inquiry = appData.inquiries.find(item => String(item.id) === String(id));
    const messageInput = document.getElementById('inquiry-reply-message');
    const message = messageInput ? messageInput.value.trim() : '';
    if (!inquiry || inquirySending) return;
    if (!inquiry.email) {
        inquiryComposerFeedback = {
            inquiryId: inquiry.id,
            type: 'error',
            message: 'This inquiry does not have a recipient email address.'
        };
        renderInquiriesAndFeedback();
        return;
    }
    if (!message) {
        inquiryComposerFeedback = {
            inquiryId: inquiry.id,
            type: 'error',
            message: 'Write a reply before sending.'
        };
        renderInquiriesAndFeedback();
        return;
    }

    inquiryDrafts.set(String(inquiry.id), message);
    const attemptKey = String(inquiry.id);
    let sendAttempt = inquirySendAttempts.get(attemptKey);
    if (!sendAttempt || sendAttempt.message !== message) {
        sendAttempt = {
            requestId: createInquiryRequestId(),
            message
        };
        inquirySendAttempts.set(attemptKey, sendAttempt);
        persistInquirySendAttempts();
    }

    inquirySending = true;
    inquiryComposerFeedback = {
        inquiryId: inquiry.id,
        type: 'loading',
        message: 'Sending your email…'
    };
    renderInquiriesAndFeedback();

    try {
        const { data, error } = await db.functions.invoke('send-inquiry-response', {
            body: {
                inquiryId: inquiry.id,
                message,
                requestId: sendAttempt.requestId
            }
        });
        if (error) {
            const sendError = new Error(data?.error || error.message);
            sendError.context = error.context;
            throw sendError;
        }
        if (!data?.sent) {
            throw new Error(data?.error || 'The email service did not confirm delivery.');
        }

        inquiryDrafts.delete(String(inquiry.id));
        inquirySendAttempts.delete(attemptKey);
        persistInquirySendAttempts();
        inquiry.responseStatus = 'responded';
        inquiry.respondedAt = data.sentAt || new Date().toISOString();
        inquiryComposerFeedback = {
            inquiryId: inquiry.id,
            type: data.warning ? 'warning' : 'success',
            message: data.warning || 'Email sent successfully.'
        };

        try {
            appData.inquiryResponses = await fetchInquiryResponses();
            appData.inquiryResponsesError = '';
        } catch (historyError) {
            appData.inquiryResponsesError =
                historyError.message || 'The response was sent, but history could not be refreshed.';
            console.error('Could not refresh inquiry email history:', historyError);
        }
        try {
            const activityError = await recordActivity(
                'Sent an inquiry email response',
                'Sent an email response to a patient inquiry.'
            );
            if (activityError) {
                console.error('Email was sent, but activity logging failed:', activityError.message);
            }
        } catch (activityError) {
            console.error('Email was sent, but activity logging failed:', activityError);
        }
    } catch (error) {
        console.error('Could not send inquiry email response:', error);
        const sendError = await getInquirySendErrorDetails(error);
        if (sendError.requiresNewRequestId) {
            inquirySendAttempts.delete(attemptKey);
            persistInquirySendAttempts();
        }
        inquiryComposerFeedback = {
            inquiryId: inquiry.id,
            type: 'error',
            message: sendError.message
        };
    } finally {
        inquirySending = false;
        renderInquiriesAndFeedback();
    }
}

function renderActivityStream() {
    const container = document.getElementById('recent-activity-stream');
    if (!container) return;

    if (!appData.activities.length) {
        container.innerHTML = '<p class="text-xs text-slate-500">No recent activity has been recorded.</p>';
        return;
    }

    container.innerHTML = appData.activities.map(act => `
        <div class="flex items-start gap-3 text-xs">
            <div class="w-2 h-2 rounded-full bg-brand-600 mt-1.5"></div>
            <div>
                <p class="font-bold text-slate-800">${escapeHtml(act.user)}</p>
                <p class="text-slate-500">${escapeHtml(act.action)}</p>
                <p class="text-[10px] text-slate-400 mt-0.5">${escapeHtml(act.time)}</p>
            </div>
        </div>
    `).join('');
}

// --- 7. MODAL POPULATION AND MUTATIONS ---
function populateSelects() {
    const patientSel = document.getElementById('book-patient-select');
    const doctorSel = document.getElementById('book-doctor-select');

    if (patientSel) {
        patientSel.replaceChildren();
        appData.patients.forEach(patient => {
            const option = document.createElement('option');
            option.value = patient.id; // int8 PK
            option.textContent = patient.full_name || patient.name;
            patientSel.append(option);
        });
        if (!appData.patients.length) {
            const option = document.createElement('option');
            option.value = '';
            option.textContent = 'No patients available';
            patientSel.append(option);
        }
    }
    if (doctorSel) {
        doctorSel.replaceChildren();
        appData.doctors.forEach(doctor => {
            const option = document.createElement('option');
            option.value = doctor.staff_id || doctor.id; // int8 FK
            option.textContent = `${doctor.name} (${doctor.specialty})`;
            doctorSel.append(option);
        });
        if (!appData.doctors.length) {
            const option = document.createElement('option');
            option.value = '';
            option.textContent = 'No doctors available';
            doctorSel.append(option);
        }
    }
    populateServiceTypes();
}

function getDoctorServices(doctor) {
    if (Array.isArray(doctor?.services) && doctor.services.length) return doctor.services;
    const specialty = String(doctor?.specialty || '').toLowerCase();
    if (specialty.includes('pediatric') && specialty.includes('breastfeeding')) return ['Pediatric consultation', 'Breastfeeding and lactation consultation'];
    if (specialty.includes('breastfeeding') || specialty.includes('lactation')) return ['Breastfeeding and lactation consultation'];
    if (specialty.includes('sonology')) return ['OB-GYN consultation', 'Ultrasound / sonology'];
    if (specialty.includes('ob-gyn')) return ['OB-GYN consultation', 'Prenatal consultation'];
    if (specialty.includes('internal medicine')) return ['Internal medicine consultation'];
    return doctor?.specialty ? [`${doctor.specialty} consultation`] : ['General consultation'];
}

function populateServiceTypes(selectedService = '') {
    const serviceSelect = document.getElementById('book-service-type');
    if (!serviceSelect) return;
    const doctorId = document.getElementById('book-doctor-select')?.value || '';
    const doctor = appData.doctors.find(item => String(item.staff_id || item.id) === String(doctorId));
    const services = getDoctorServices(doctor);
    serviceSelect.replaceChildren();
    services.forEach(service => {
        const option = document.createElement('option');
        option.value = service;
        option.textContent = service;
        serviceSelect.append(option);
    });
    if (selectedService && !services.includes(selectedService)) {
        const legacyOption = document.createElement('option');
        legacyOption.value = selectedService;
        legacyOption.textContent = `${selectedService} (existing appointment)`;
        serviceSelect.append(legacyOption);
    }
    serviceSelect.value = selectedService && [...serviceSelect.options].some(option => option.value === selectedService)
        ? selectedService
        : services[0] || '';
}

function openEditScheduleModal(id) {
    if (!canManageAppointments()) {
        showToast('You do not have permission to change appointments.');
        return;
    }

    const appointment = appData.appointments.find(item => String(item.id) === String(id));
    const form = document.querySelector('#modal-book-appointment form');
    if (!appointment || !form) return;
    if (isAppointmentLocked(appointment)) {
        showToast('Completed, no-show, or past appointments cannot be changed.');
        return;
    }

    populateSelects();
    form.reset();
    document.getElementById('book-appointment-id').value = String(appointment.id);
    document.getElementById('book-patient-select').value = appointment.patient_id;
    document.getElementById('book-doctor-select').value = appointment.staff_id;
    populateServiceTypes(appointment.service);
    document.getElementById('book-date').value = appointment.date;
    document.getElementById('book-date').min = dateKey(new Date());
    refreshAppointmentTimeSlots(appointment.id);
    document.getElementById('book-time').value = appointment.time;
    document.getElementById('book-notes').value = appointment.notes || '';
    document.getElementById('book-appointment-modal-title').textContent = 'Edit Appointment';
    document.getElementById('book-appointment-submit').textContent = 'Save Changes';
    document.getElementById('modal-book-appointment')?.classList.remove('hidden');
    document.getElementById('book-patient-select')?.focus();
}

function openAppointmentDetails(id) {
    const appointment = appData.appointments.find(item => String(item.id) === String(id));
    if (!appointment) return;

    lastAppointmentDetailsTrigger = document.activeElement;
    document.getElementById('appointment-details-title').textContent = 'Appointment Details';
    document.getElementById('appointment-details-service').textContent = appointment.service || 'Not specified';
    document.getElementById('appointment-details-patient').textContent = appointment.patient || 'Unknown Patient';
    document.getElementById('appointment-details-doctor').textContent = appointment.doctor || 'Unknown Staff';
    document.getElementById('appointment-details-date').textContent = appointment.date || 'Not specified';
    document.getElementById('appointment-details-time').textContent = appointment.time || 'Not specified';
    document.getElementById('appointment-details-status').textContent = normalizeAppointmentStatus(appointment.status);
    document.getElementById('appointment-details-notes').textContent = appointment.notes || 'No notes added.';

    const editButton = document.getElementById('appointment-details-edit');
    editButton.hidden = !canManageAppointments() || isAppointmentLocked(appointment);
    editButton.dataset.appointmentId = String(appointment.id);
    const outcomeActions = document.getElementById('appointment-details-outcomes');
    const canSetOutcome = canManageAppointments() &&
        isAppointmentPast(appointment) &&
        normalizeAppointmentStatus(appointment.status) === 'Needs Review';
    outcomeActions.hidden = !canSetOutcome;
    outcomeActions.classList.toggle('hidden', !canSetOutcome);
    outcomeActions.querySelectorAll('[data-appointment-outcome]').forEach(button => {
        button.dataset.appointmentId = String(appointment.id);
        button.disabled = false;
    });
    document.getElementById('modal-appointment-details')?.classList.remove('hidden');
    document.getElementById('appointment-details-close')?.focus();
}

function editAppointmentFromDetails(button) {
    const id = button.dataset.appointmentId;
    closeModal('modal-appointment-details');
    openEditScheduleModal(id);
}

async function updateAppointmentOutcome(button) {
    if (!canManageAppointments()) {
        showToast('You do not have permission to update appointment outcomes.');
        return;
    }

    const id = button.dataset.appointmentId;
    const outcome = button.dataset.appointmentOutcome;
    if (!['Completed', 'No-show'].includes(outcome)) {
        showToast('Choose a valid appointment outcome.');
        return;
    }

    const appointment = appData.appointments.find(item => String(item.id) === String(id));
    if (
        !appointment ||
        !isAppointmentPast(appointment) ||
        normalizeAppointmentStatus(appointment.status) !== 'Needs Review'
    ) {
        showToast('This appointment is no longer awaiting an outcome.');
        return;
    }

    const buttons = document.querySelectorAll('#appointment-details-outcomes [data-appointment-outcome]');
    buttons.forEach(item => { item.disabled = true; });
    try {
        const { data, error } = await db
            .from('appointments')
            .update({ status: outcome })
            .eq('id', appointment.id)
            .eq('status', 'Needs Review')
            .select('id')
            .maybeSingle();

        if (error) throw error;
        if (!data) {
            showToast('Another user already updated this appointment. Refresh and try again.');
            return;
        }

        appointment.status = outcome;
        document.getElementById('appointment-details-status').textContent = normalizeAppointmentStatus(outcome);
        const outcomeActions = document.getElementById('appointment-details-outcomes');
        outcomeActions.hidden = true;
        outcomeActions.classList.add('hidden');
        renderDashboardMetrics();
        renderMiniCalendar();

        const activityError = await recordActivity(
            `${outcome === 'Completed' ? 'Completed' : 'Marked as no-show'} appointment for ${appointment.patient} on ${appointment.date}`,
            `${appointment.service} with ${appointment.doctor} at ${appointment.time}`
        );
        showToast(activityError
            ? `Appointment outcome saved, but activity logging failed: ${activityError.message}`
            : `Appointment marked ${outcome === 'Completed' ? 'completed' : 'as a no-show'}.`);
    } catch (error) {
        console.error('Could not update appointment outcome:', error);
        showToast(`Could not update appointment outcome: ${error.message || 'Please try again.'}`);
    } finally {
        buttons.forEach(item => { item.disabled = false; });
    }
}

function openNewAppointmentModal() {
    if (!canManageAppointments()) {
        showToast('You do not have permission to create appointments.');
        return;
    }

    populateSelects();
    const form = document.querySelector('#modal-book-appointment form');
    form?.reset();
    document.getElementById('book-appointment-id').value = '';
    document.getElementById('book-appointment-modal-title').textContent = 'Book New Appointment';
    document.getElementById('book-appointment-submit').textContent = 'Confirm Booking';
    const dateInput = document.getElementById('book-date');
    if (dateInput) {
        const today = dateKey(new Date());
        const selectedDate = dateKey(selectedCalendarDate);
        dateInput.value = selectedDate >= today ? selectedDate : today;
        dateInput.min = today;
    }
    refreshAppointmentTimeSlots();
    document.getElementById('modal-book-appointment')?.classList.remove('hidden');
    document.getElementById('book-patient-select')?.focus();
}

function closeModal(id) {
    document.getElementById(id)?.classList.add('hidden');
    if (id === 'modal-appointment-details') {
        lastAppointmentDetailsTrigger?.focus();
        lastAppointmentDetailsTrigger = null;
    }
}

function initializeAppointmentDialogAccessibility() {
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        const openModalElement = document.querySelector(
            '#modal-appointment-details:not(.hidden), #modal-book-appointment:not(.hidden)'
        );
        if (openModalElement) closeModal(openModalElement.id);
    });
}

async function handleBookAppointment(e) {
    e.preventDefault();
    if (!canManageAppointments()) {
        showToast('You do not have permission to change appointments.');
        return;
    }

    const submitButton = document.getElementById('book-appointment-submit');
    const appointmentId = document.getElementById('book-appointment-id').value;
    const appointmentBeingEdited = appData.appointments.find(item => String(item.id) === String(appointmentId));
    if (appointmentId && appointmentBeingEdited && isAppointmentLocked(appointmentBeingEdited)) {
        showToast('Completed, no-show, or past appointments cannot be changed.');
        return;
    }

    const patientId = document.getElementById('book-patient-select').value;
    const staffId = document.getElementById('book-doctor-select').value;
    const service = document.getElementById('book-service-type').value;
    const date = document.getElementById('book-date').value;
    const timeSlot = document.getElementById('book-time').value;
    const notes = document.getElementById('book-notes').value.trim();

    if (!patientId || !staffId || !service || !date || !timeSlot) {
        showToast('Complete all required appointment details.');
        return;
    }
    if (date < dateKey(new Date())) {
        showToast('Appointments cannot be booked or moved to a past date.');
        return;
    }

    const { start_time, end_time } = parseTimeRange(timeSlot);
    const selectedDoctor = appData.doctors.find(d => String(d.staff_id || d.id) === String(staffId));
    const selectedPatient = appData.patients.find(p => String(p.id) === String(patientId));

    if (submitButton) submitButton.disabled = true;

    try {
        const hasConflict = await hasAppointmentTimeConflict(
            staffId,
            date,
            start_time,
            end_time,
            appointmentId
        );
        if (hasConflict) {
            showToast('That doctor already has an appointment during this time. Choose another slot.');
            document.getElementById('book-time')?.focus();
            return;
        }

        const payload = {
            patient_id: parseInt(patientId, 10),
            staff_id: parseInt(staffId, 10),
            service_type: service,
            appointment_date: date,
            start_time: start_time,
            end_time: end_time,
            notes: notes
        };

        if (appointmentId) {
            const previousAppointment = appData.appointments.find(item => String(item.id) === String(appointmentId));
            const { error } = await db
                .from('appointments')
                .update(payload)
                .eq('id', appointmentId);

            if (error) throw error;
            const changes = [];
            if (previousAppointment && String(previousAppointment.patient_id) !== String(patientId)) {
                changes.push(`Patient: ${previousAppointment.patient} to ${selectedPatient?.full_name || 'patient'}`);
            }
            if (previousAppointment && String(previousAppointment.staff_id) !== String(staffId)) {
                changes.push(`Doctor: ${previousAppointment.doctor} to ${selectedDoctor?.name || 'doctor'}`);
            }
            if (previousAppointment && previousAppointment.service !== service) {
                changes.push(`Service: ${previousAppointment.service} to ${service}`);
            }
            if (previousAppointment && previousAppointment.date !== date) {
                changes.push(`Date: ${previousAppointment.date} to ${date}`);
            }
            const newTime = formatTimeRange(start_time, end_time);
            if (previousAppointment && previousAppointment.time !== newTime) {
                changes.push(`Time: ${previousAppointment.time} to ${newTime}`);
            }
            if (previousAppointment && previousAppointment.notes !== notes) {
                changes.push('Appointment notes updated.');
            }
            const activityError = await recordActivity(
                `Updated appointment for ${selectedPatient?.full_name || previousAppointment?.patient || 'patient'} on ${date}`,
                changes.join('; ') || `Updated appointment details for ${service} with ${selectedDoctor?.name || 'doctor'}.`
            );
            showToast(activityError
                ? `Appointment saved, but activity logging failed: ${activityError.message}`
                : `Appointment updated for ${selectedPatient?.full_name || 'patient'}.`);
        } else {
            payload.status = 'Confirmed';
            const { error } = await db
                .from('appointments')
                .insert([payload]);

            if (error) throw error;

            const activityError = await recordActivity(
                `Booked an appointment for ${selectedPatient?.full_name || 'patient'} on ${date}`,
                `${service} with ${selectedDoctor?.name || 'doctor'} at ${formatTimeRange(start_time, end_time)}`
            );
            showToast(activityError
                ? `Appointment saved, but activity logging failed: ${activityError.message}`
                : `Appointment booked for ${selectedPatient?.full_name || 'patient'}!`);
        }

        appData.appointments = await fetchAppointments();
        appData.appointmentsError = '';
        renderDashboardMetrics();
        appData.activities = await fetchActivities();

        const [year, month, day] = date.split('-').map(Number);
        selectedCalendarDate = new Date(year, month - 1, day);
        calendarMonth = new Date(year, month - 1, 1);
        renderMiniCalendar();
        renderActivityStream();
        closeModal('modal-book-appointment');
        document.querySelector('#modal-book-appointment form')?.reset();
    } catch (error) {
        console.error('Error saving appointment:', error);
        showToast(error.code === '23P01'
            ? 'That doctor already has an appointment during this time. Choose another slot.'
            : `Failed to save appointment: ${error.message}`);
    } finally {
        if (submitButton) submitButton.disabled = false;
    }
}

async function deleteAppointment(id) {
    if (!canManageAppointments()) {
        showToast('You do not have permission to delete appointments.');
        return;
    }

    const appointment = appData.appointments.find(item => String(item.id) === String(id));
    if (!appointment) return;
    if (isAppointmentLocked(appointment)) {
        showToast('Completed, no-show, or past appointments cannot be deleted.');
        return;
    }

    if (!window.confirm(`Delete the appointment for ${appointment.patient} on ${appointment.date}? This cannot be undone.`)) return;

    try {
        const { error } = await db
            .from('appointments')
            .delete()
            .eq('id', id);

        if (error) throw error;

        appData.appointments = appData.appointments.filter(item => String(item.id) !== String(id));
        appData.appointmentsTotal = Math.max(0, appData.appointmentsTotal - 1);
        appData.appointmentsError = '';
        renderDashboardMetrics();
        renderMiniCalendar();
        const activityError = await recordActivity(
            `Deleted appointment for ${appointment.patient} on ${appointment.date}`,
            `${appointment.service} with ${appointment.doctor} at ${appointment.time}`
        );
        showToast(activityError
            ? `Appointment deleted, but activity logging failed: ${activityError.message}`
            : 'Appointment deleted.');
    } catch (error) {
        console.error('Error deleting appointment:', error);
        showToast(`Failed to delete appointment: ${error.message}`);
    }
}

async function completeAppointment(id) {
    if (!canManageAppointments()) {
        showToast('You do not have permission to update appointment status.');
        return;
    }

    const appointment = appData.appointments.find(item => String(item.id) === String(id));
    if (!appointment) return;

    const status = normalizeAppointmentStatus(appointment.status);
    if (
        isAppointmentLocked(appointment) ||
        status === 'Cancelled' ||
        !isAppointmentTimeElapsed(appointment)
    ) {
        showToast('Only appointments that have passed their scheduled end time can be completed.');
        return;
    }

    if (!window.confirm(`Mark the appointment for ${appointment.patient} on ${appointment.date} as completed?`)) return;

    try {
        const { error } = await db
            .from('appointments')
            .update({ status: 'Completed' })
            .eq('id', id);

        if (error) throw error;

        appointment.status = 'Completed';
        renderDashboardMetrics();
        renderMiniCalendar();
        const activityError = await recordActivity(
            `Completed appointment for ${appointment.patient} on ${appointment.date}`,
            `${appointment.service} with ${appointment.doctor} at ${appointment.time}`
        );
        showToast(activityError
            ? `Appointment completed, but activity logging failed: ${activityError.message}`
            : `Appointment for ${appointment.patient} marked completed.`);
    } catch (error) {
        console.error('Error updating appointment:', error);
        showToast(`Failed to update status: ${error.message}`);
    }
}

async function resolveInquiry(id) {
    const inq = appData.inquiries.find(i => String(i.id) === String(id));
    if (!inq || inq.resolutionStatus === 'resolved') return;

    try {
        const { data: updatedInquiry, error } = await db
            .from('inquiries')
            .update({ resolution_status: 'resolved' })
            .eq('inquiry_id', inq.id)
            .select('inquiry_id, resolution_status')
            .maybeSingle();

        if (error) throw error;
        if (!updatedInquiry) {
            throw new Error('No inquiry was updated. Check that your account has permission to update inquiries.');
        }

        inq.resolutionStatus = updatedInquiry.resolution_status || 'resolved';
        renderInquiriesAndFeedback();
        const activityError = await recordActivity(
            'Resolved a patient inquiry',
            'Marked the inquiry as resolved.'
        );
        showToast(activityError
            ? `Inquiry resolved, but activity logging failed: ${activityError.message}`
            : 'Inquiry marked as resolved.');
    } catch (error) {
        console.error('Error resolving inquiry:', error);
        showToast(`Failed to update inquiry: ${error.message}`);
    }
}

async function settingsLogout() {
    if (!confirm('Are you sure you want to log out?')) return;

    try {
        const { error } = await db.auth.signOut();
        if (error) throw error;

        clearSensitiveApplicationData(currentAuthUser?.id);
        window.location.href = 'index.html';
    } catch (error) {
        console.error('Could not log out:', error);
        const message = error.message
            ? `Could not log out: ${error.message}`
            : 'Could not log out. Please try again.';
        if (typeof settingsShowToast === 'function') {
            settingsShowToast(message);
        } else {
            showToast(message);
        }
    }
}

function showToast(msg) {
    const toast = document.getElementById('toast');
    const toastMsg = document.getElementById('toast-message');
    if (toast && toastMsg) {
        toastMsg.innerText = msg;
        toast.classList.remove('translate-y-20', 'opacity-0');
        setTimeout(() => {
            toast.classList.add('translate-y-20', 'opacity-0');
        }, 3000);
    }
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    })[character]);
}

// --- 8. CALENDAR AND SCHEDULER ---
let calendarMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
let selectedCalendarDate = new Date();
let appliedAppointmentFilters = { from: '', to: '', doctor: '', view: 'all', status: '' };

function dateKey(d) {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
}

function getFilteredAppointments() {
    const { from, to, doctor, view, status } = appliedAppointmentFilters;
    const today = dateKey(new Date());
    const query = (document.getElementById('appointment-search')?.value || '').trim().toLowerCase();
    return appData.appointments.filter(appointment =>
        (!from || appointment.date >= from) &&
        (!to || appointment.date <= to) &&
        (!doctor || appointment.doctor === doctor) &&
        (view === 'all' || (view === 'today' ? appointment.date === today : appointment.date > today)) &&
        (!status || (status === 'pending'
            ? isPendingAppointment(appointment)
            : normalizeAppointmentStatus(appointment.status) === 'Needs Review')) &&
        (!query || `${appointment.patient} ${appointment.doctor} ${appointment.service} ${appointment.notes || ''}`.toLowerCase().includes(query))
    );
}

function initializeAppointmentReportFilter() {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('report_status');
    if (!status) return;

    const from = getReportDateKey(params.get('from'));
    const to = getReportDateKey(params.get('to'));
    if (
        !['pending', 'needs-outcome'].includes(status) ||
        !from ||
        !to ||
        from > to
    ) {
        console.warn('Ignoring an invalid appointment report filter.');
        return;
    }

    appointmentReportFilter = { status, from, to };
    appliedAppointmentFilters = {
        from,
        to,
        doctor: '',
        view: 'all',
        status
    };
}

function renderAppointmentReportResults() {
    const section = document.getElementById('appointment-report-results');
    const title = document.getElementById('appointment-report-results-title');
    const summary = document.getElementById('appointment-report-results-summary');
    const list = document.getElementById('appointment-report-results-list');
    if (!section || !title || !summary || !list) return;

    section.hidden = !appointmentReportFilter;
    if (!appointmentReportFilter) return;

    const { status, from, to } = appointmentReportFilter;
    const needsOutcome = status === 'needs-outcome';
    const appointments = getFilteredAppointments();
    title.textContent = needsOutcome ? 'Appointments needing an outcome' : 'Pending appointments';
    summary.textContent = `Showing ${appointments.length} appointment${appointments.length === 1 ? '' : 's'} from ${from} to ${to}.`;
    list.replaceChildren();

    if (appData.appointmentsError) {
        const error = document.createElement('p');
        error.className = 'rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700';
        error.textContent = 'Appointments could not be loaded. Please refresh and try again.';
        list.append(error);
        return;
    }

    if (!appointments.length) {
        const empty = document.createElement('p');
        empty.className = 'rounded-xl bg-slate-50 p-4 text-sm text-slate-500';
        empty.textContent = `No ${needsOutcome ? 'appointments needing an outcome' : 'pending appointments'} in this date range.`;
        list.append(empty);
        return;
    }

    appointments.forEach(appointment => {
        const card = document.createElement('article');
        card.className = 'appointment-report-result-card';

        const details = document.createElement('div');
        const service = document.createElement('h3');
        service.className = 'font-semibold text-slate-800';
        service.textContent = appointment.service || 'Appointment';
        const patient = document.createElement('p');
        patient.className = 'mt-1 text-sm text-slate-600';
        patient.textContent = `${appointment.patient || 'Unknown Patient'} · ${appointment.doctor || 'Unknown Staff'}`;
        const schedule = document.createElement('p');
        schedule.className = 'mt-1 text-xs text-slate-500';
        schedule.textContent = `${appointment.date} · ${appointment.time}`;
        const appointmentStatus = document.createElement('p');
        appointmentStatus.className = 'mt-2 text-xs font-semibold text-slate-700';
        appointmentStatus.textContent = normalizeAppointmentStatus(appointment.status);
        details.append(service, patient, schedule, appointmentStatus);

        card.append(details, createAppointmentActions(appointment));
        list.append(card);
    });
}

function createAppointmentActions(appointment) {
    const actions = document.createElement('div');
    actions.className = 'mt-2 flex flex-wrap justify-end gap-1';
    const details = document.createElement('button');
    details.type = 'button';
    details.className = 'rounded-lg border border-slate-200 px-1.5 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-50';
    details.textContent = 'Details';
    details.addEventListener('click', () => openAppointmentDetails(appointment.id));
    actions.append(details);

    if (!canManageAppointments()) return actions;

    const locked = isAppointmentLocked(appointment);
    const status = normalizeAppointmentStatus(appointment.status);
    if (!locked && status !== 'Cancelled' && isAppointmentTimeElapsed(appointment)) {
        const complete = document.createElement('button');
        complete.type = 'button';
        complete.className = 'rounded-lg border border-emerald-200 px-1.5 py-1 text-[10px] font-semibold text-emerald-700 hover:bg-emerald-50';
        complete.textContent = 'Complete';
        complete.addEventListener('click', () => completeAppointment(appointment.id));
        actions.append(complete);
    }
    if (!locked) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'rounded-lg border border-rose-200 px-1.5 py-1 text-[10px] font-semibold text-rose-700 hover:bg-rose-50';
        remove.textContent = 'Delete';
        remove.addEventListener('click', () => deleteAppointment(appointment.id));
        actions.append(remove);
    }
    return actions;
}

function renderBookedAppointments() {
    const list = document.getElementById('booked-appointments-list');
    if (!list) return;
    const dateLabel = document.getElementById('booked-appointments-date');
    if (dateLabel) dateLabel.textContent = selectedCalendarDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    const appointments = getFilteredAppointments().filter(appointment => appointment.date === dateKey(selectedCalendarDate));
    list.replaceChildren();
    if (!appointments.length) {
        const empty = document.createElement('p');
        empty.className = 'rounded-xl bg-slate-50 p-3 text-xs text-slate-500';
        empty.textContent = 'No booked appointments for this day.';
        list.append(empty);
        return;
    }
    appointments.forEach(appointment => {
        const card = document.createElement('article');
        card.className = 'rounded-xl border border-slate-200 bg-white p-3';
        const details = document.createElement('div');
        details.className = 'flex flex-wrap items-start justify-between gap-2';
        const summary = document.createElement('div');
        const service = document.createElement('p');
        service.className = 'font-semibold text-slate-800';
        service.textContent = appointment.service;
        const patient = document.createElement('p');
        patient.className = 'mt-1 text-slate-600';
        patient.textContent = `${appointment.patient} · ${appointment.doctor}`;
        summary.append(service, patient);
        if (normalizeAppointmentStatus(appointment.status) === 'Needs Review') {
            const outcomeStatus = document.createElement('span');
            outcomeStatus.className = 'mt-2 inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800';
            outcomeStatus.textContent = 'Needs outcome';
            summary.append(outcomeStatus);
        }
        const time = document.createElement('span');
        time.className = 'shrink-0 rounded-lg bg-brand-50 px-2 py-1 font-semibold text-brand-700';
        time.textContent = appointment.time;
        details.append(summary, time);
        card.append(details);
        if (appointment.notes) {
            const notes = document.createElement('p');
            notes.className = 'mt-2 whitespace-pre-wrap text-slate-500';
            notes.textContent = appointment.notes;
            card.append(notes);
        }
        const actions = createAppointmentActions(appointment);
        if (actions) card.append(actions);
        list.append(card);
    });
}

function normalizeAppointmentStatus(status) {
    const value = String(status || 'Scheduled').trim();
    const knownStatuses = {
        scheduled: 'Scheduled',
        completed: 'Completed',
        done: 'Completed',
        'no-show': 'No-show',
        'no show': 'No-show',
        no_show: 'No-show',
        noshow: 'No-show',
        'needs review': 'Needs Review',
        needs_review: 'Needs Review',
        'awaiting outcome': 'Needs Review',
        cancelled: 'Cancelled',
        canceled: 'Cancelled',
        rescheduled: 'Rescheduled'
    };
    return knownStatuses[value.toLowerCase()] || value || 'Unspecified';
}

function isAppointmentPast(appointment, today = dateKey(new Date())) {
    return Boolean(appointment.date) && appointment.date < today;
}

function isAppointmentTimeElapsed(appointment, now = new Date()) {
    const today = dateKey(now);
    if (isAppointmentPast(appointment, today)) return true;
    if (!appointment.date || appointment.date !== today) return false;

    const endTime = parseTimeRange(appointment.time || '').end_time;
    if (!endTime) return false;
    const appointmentEnd = new Date(`${appointment.date}T${endTime}`);
    return !Number.isNaN(appointmentEnd.getTime()) && appointmentEnd <= now;
}

function isAppointmentLocked(appointment, today = dateKey(new Date())) {
    return ['Completed', 'No-show'].includes(normalizeAppointmentStatus(appointment.status)) ||
        isAppointmentPast(appointment, today);
}

async function markPastAppointmentsForReview() {
    if (!canManageAppointments() || pastAppointmentReviewInProgress) return;

    const closedStatuses = ['Completed', 'Cancelled', 'No-show', 'Needs Review'];
    const pastAppointments = appData.appointments.filter(appointment =>
        isAppointmentPast(appointment) &&
        !closedStatuses.includes(normalizeAppointmentStatus(appointment.status))
    );
    if (!pastAppointments.length) return;

    pastAppointmentReviewInProgress = true;
    try {
        const appointmentIds = pastAppointments.map(appointment => appointment.id);
        const { data: updatedAppointments, error } = await db
            .from('appointments')
            .update({ status: 'Needs Review' })
            .in('id', appointmentIds)
            .lt('appointment_date', dateKey(new Date()))
            .or('status.is.null,status.not.in.("Completed","completed","Cancelled","cancelled","Canceled","canceled","Done","done","No-show","no-show","No Show","no show","no_show","Needs Review","needs review","Needs_Review","needs_review")')
            .select('id');

        if (error) throw error;

        const updatedIds = (updatedAppointments || []).map(appointment => String(appointment.id));
        if (!updatedIds.length) return;

        const pastAppointmentIds = new Set(updatedIds);
        appData.appointments.forEach(appointment => {
            if (pastAppointmentIds.has(String(appointment.id))) {
                appointment.status = 'Needs Review';
            }
        });
        renderDashboardMetrics();
        renderMiniCalendar();

        const activityError = await recordActivity(
            'Flagged past appointments for review',
            `Marked ${updatedIds.length} past appointment${updatedIds.length === 1 ? '' : 's'} as needing an outcome.`
        );
        showToast(activityError
            ? `Past appointments were flagged for review, but activity logging failed: ${activityError.message}`
            : `${updatedIds.length} past appointment${updatedIds.length === 1 ? '' : 's'} need${updatedIds.length === 1 ? 's' : ''} an outcome.`);
    } catch (error) {
        console.error('Could not flag past appointments for review:', error);
        showToast(`Could not flag past appointments for review: ${error.message || 'Please try again.'}`);
    } finally {
        pastAppointmentReviewInProgress = false;
    }
}

function initializePastAppointmentReview() {
    if (!canManageAppointments()) return;

    if (!pastAppointmentReviewListenersInitialized) {
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible') {
                markPastAppointmentsForReview();
            }
        });
        window.addEventListener('focus', markPastAppointmentsForReview);
        pastAppointmentReviewListenersInitialized = true;
    }

    if (pastAppointmentReviewTimer !== null) {
        window.clearTimeout(pastAppointmentReviewTimer);
    }
    const now = new Date();
    const nextMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
    pastAppointmentReviewTimer = window.setTimeout(async () => {
        await markPastAppointmentsForReview();
        initializePastAppointmentReview();
    }, Math.max(1000, nextMidnight.getTime() - now.getTime()));
}

function renderMiniCalendar() {
    const grid = document.getElementById('mini-calendar-grid');
    if (!grid) return;
    const title = document.getElementById('mini-calendar-title');
    const monthLabel = calendarMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (title) title.textContent = monthLabel;
    const first = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 1);
    const offset = (first.getDay() + 6) % 7;
    const days = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate();
    const prevDays = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), 0).getDate();
    const cells = [];

    for (let i = 0; i < 42; i++) {
        let day, date, other = false;
        if (i < offset) {
            day = prevDays - offset + i + 1;
            date = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() - 1, day);
            other = true;
        } else if (i >= offset + days) {
            day = i - offset - days + 1;
            date = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, day);
            other = true;
        } else {
            day = i - offset + 1;
            date = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), day);
        }
        const value = dateKey(date);
        const selected = value === dateKey(selectedCalendarDate);
        const today = value === dateKey(new Date());
        const appointmentCount = appData.appointments.filter(appointment => appointment.date === value).length;
        const colorClass = selected
            ? 'bg-brand-600 text-white font-bold shadow-sm'
            : today
                ? 'border border-brand-600 text-brand-700'
                : other
                    ? 'text-slate-300'
                    : 'hover:bg-slate-100';
        const marker = appointmentCount
            ? `<span class="absolute bottom-0.5 h-1 w-1 rounded-full ${selected ? 'bg-white' : 'bg-brand-600'}" aria-hidden="true"></span>`
            : '';
        const label = `${date.toLocaleDateString()}${appointmentCount ? `, ${appointmentCount} appointment${appointmentCount === 1 ? '' : 's'}` : ''}`;
        cells.push(`<button type="button" data-calendar-date="${value}" onclick="selectCalendarDate(this.dataset.calendarDate)" class="relative mx-auto flex h-7 w-7 items-center justify-center rounded-full ${colorClass}" aria-label="${label}">${day}${marker}</button>`);
    }
    grid.innerHTML = cells.join('');
    renderScheduleCalendarHeader();
    renderScheduleGrid();
    renderBookedAppointments();
}

function changeCalendarMonth(delta) {
    calendarMonth = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + delta, 1);
    selectedCalendarDate = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), Math.min(selectedCalendarDate.getDate(), new Date(calendarMonth.getFullYear(), calendarMonth.getMonth() + 1, 0).getDate()));
    renderMiniCalendar();
}

function shiftScheduleDate(delta) {
    const mode = document.getElementById('calendar-view-type')?.value || 'Weekly';
    if (mode === 'Monthly') {
        changeCalendarMonth(delta < 0 ? -1 : 1);
        return;
    }
    selectedCalendarDate = new Date(selectedCalendarDate);
    selectedCalendarDate.setDate(selectedCalendarDate.getDate() + (mode === 'Daily' ? (delta < 0 ? -1 : 1) : delta));
    calendarMonth = new Date(selectedCalendarDate.getFullYear(), selectedCalendarDate.getMonth(), 1);
    renderMiniCalendar();
}

function selectCalendarDate(value) {
    const [y, m, d] = value.split('-').map(Number);
    selectedCalendarDate = new Date(y, m - 1, d);
    calendarMonth = new Date(y, m - 1, 1);
    renderMiniCalendar();
}

function appointmentStartHour(appointment) {
    if (!appointment.time) return null;
    const parts = appointment.time.split('-')[0].trim().match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    if (!parts) return null;
    let hour = parseInt(parts[1], 10);
    const period = parts[3].toUpperCase();
    if (period === 'PM' && hour < 12) hour += 12;
    if (period === 'AM' && hour === 12) hour = 0;
    return hour;
}

function renderScheduleGrid() {
    const grid = document.getElementById('interactive-schedule-grid');
    if (!grid) return;
    const mode = document.getElementById('calendar-view-type')?.value || 'Weekly';
    const weekStart = new Date(selectedCalendarDate);
    weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
    const dates = mode === 'Daily'
        ? [new Date(selectedCalendarDate)]
        : Array.from({ length: 7 }, (_, index) => new Date(weekStart.getFullYear(), weekStart.getMonth(), weekStart.getDate() + index));
    const visibleAppointments = getFilteredAppointments().filter(appointment => dates.some(date => dateKey(date) === appointment.date));
    const columns = dates.length === 1 ? 'grid-cols-2' : 'grid-cols-8';
    const rows = [];

    for (let hour = 8; hour <= 17; hour++) {
        const label = new Date(2000, 0, 1, hour).toLocaleTimeString(undefined, { hour: '2-digit', hour12: true });
        const cells = dates.map(date => {
            const appointments = visibleAppointments.filter(appointment =>
                appointment.date === dateKey(date) && appointmentStartHour(appointment) === hour
            );
            const cell = document.createElement('div');
            cell.className = 'min-w-0 border-l border-slate-100 px-1 py-1 space-y-1';
            appointments.forEach((appointment, index) => {
                const card = document.createElement('article');
                const colors = [
                    'bg-purple-50 border-purple-200 text-purple-900',
                    'bg-emerald-50 border-emerald-200 text-emerald-900',
                    'bg-amber-50 border-amber-200 text-amber-900',
                    'bg-rose-50 border-rose-200 text-rose-900',
                    'bg-brand-50 border-brand-200 text-brand-900'
                ];
                card.className = `rounded-lg border p-1.5 ${colors[index % colors.length]}`;
                const service = document.createElement('p');
                service.className = 'truncate font-bold';
                service.textContent = appointment.service;
                const patient = document.createElement('p');
                patient.className = 'truncate text-[10px]';
                patient.textContent = appointment.patient;
                card.append(service, patient);
                if (normalizeAppointmentStatus(appointment.status) === 'Needs Review') {
                    const outcomeStatus = document.createElement('span');
                    outcomeStatus.className = 'mt-1 inline-flex rounded-full bg-amber-100 px-1.5 py-0.5 text-[9px] font-semibold text-amber-800';
                    outcomeStatus.textContent = 'Needs outcome';
                    card.append(outcomeStatus);
                }
                const actions = createAppointmentActions(appointment);
                if (actions) card.append(actions);
                cell.append(card);
            });
            return cell;
        });
        const row = document.createElement('div');
        row.className = `grid ${columns} min-h-24 items-start border-b border-slate-100`;
        const time = document.createElement('span');
        time.className = 'pt-2 text-center font-medium text-slate-400';
        time.textContent = label;
        row.append(time, ...cells);
        rows.push(row);
    }
    grid.replaceChildren(...rows);
}

function renderScheduleCalendarHeader() {
    const mode = document.getElementById('calendar-view-type')?.value || 'Weekly';
    const title = document.getElementById('schedule-calendar-title');
    const start = new Date(selectedCalendarDate);
    start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
    if (title) {
        title.textContent = mode === 'Daily'
            ? selectedCalendarDate.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
            : mode === 'Monthly'
                ? selectedCalendarDate.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
                : `Week of ${start.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`;
    }
    const weekHeader = document.getElementById('schedule-week-header');
    if (weekHeader) {
        const labels = ['MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN'];
        weekHeader.className = `grid ${mode === 'Daily' ? 'grid-cols-2' : 'grid-cols-8'} text-xs font-semibold text-slate-500 text-center pb-3 border-b border-slate-100`;
        weekHeader.innerHTML = '<div class="text-slate-400">GMT+8</div>' + labels.map((label, i) => {
            const date = new Date(start);
            date.setDate(start.getDate() + i);
            const active = dateKey(date) === dateKey(selectedCalendarDate);
            return mode === 'Daily' ? (active ? `<div class="text-brand-600 font-bold">${date.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}</div>` : '') : `<div class="${active ? 'text-brand-600 font-bold' : ''}">${label} ${date.getDate()}</div>`;
        }).join('');
    }
}

function refreshAppointmentTimeSlots(excludeId = '') {
    const timeSelect = document.getElementById('book-time');
    const timeHelp = document.getElementById('book-time-help');
    const doctorId = document.getElementById('book-doctor-select')?.value || '';
    const date = document.getElementById('book-date')?.value || '';
    if (!timeSelect) return;

    timeSelect.replaceChildren();
    if (!doctorId || !date) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'Select a doctor and date first';
        timeSelect.append(option);
        if (timeHelp) timeHelp.textContent = '';
        return;
    }

    const defaultSlots = [
        '10:00 AM - 11:00 AM',
        '11:00 AM - 12:00 PM',
        '02:00 PM - 03:00 PM',
        '03:00 PM - 04:00 PM',
        '04:00 PM - 05:00 PM'
    ];

    const availableSlots = defaultSlots.filter(slot => !appData.appointments.some(appointment =>
        String(appointment.staff_id) === String(doctorId) &&
        appointment.date === date &&
        String(appointment.id) !== String(excludeId) &&
        !['Completed', 'Cancelled', 'No-show', 'Needs Review'].includes(normalizeAppointmentStatus(appointment.status)) &&
        timeRangeOverlaps(slot, appointment.time)
    ));

    if (!availableSlots.length) {
        const option = document.createElement('option');
        option.value = '';
        option.textContent = 'No available slots';
        timeSelect.append(option);
        if (timeHelp) timeHelp.textContent = 'No open times for this doctor on this date. Choose another doctor or date.';
        return;
    }

    availableSlots.forEach(slot => {
        const option = document.createElement('option');
        option.value = slot;
        option.textContent = slot;
        timeSelect.append(option);
    });
    if (timeHelp) timeHelp.textContent = 'Times already booked for this doctor are unavailable.';
}

function initAppointmentControls() {
    const doctorSelect = document.getElementById('appointment-filter-doctor');
    if (doctorSelect) {
        const allDoctors = document.createElement('option');
        allDoctors.value = '';
        allDoctors.textContent = 'All doctors';
        doctorSelect.replaceChildren(allDoctors);
        appData.doctors.forEach(doctor => {
            const option = document.createElement('option');
            option.value = doctor.name;
            option.textContent = doctor.name;
            doctorSelect.append(option);
        });
    }
    const dateInput = document.getElementById('book-date');
    if (dateInput) {
        const today = dateKey(new Date());
        dateInput.min = today;
        if (!dateInput.value) dateInput.value = today;
    }
}

// --- 9. APP INITIALIZATION LISTENER ---
window.addEventListener('load', function() {
    initializePageNavigation();
    initializeAppointmentReportFilter();
    initializeStaffDirectoryControls();
    initializeReportDateFilters();
    initializeAppointmentDialogAccessibility();
    renderCurrentUserProfile();

    (async function initializeApplicationData() {
        try {
            await initializeAuthenticatedUser();
            if (!enforcePageAccess()) return;
            initializeSessionTimeout(currentAuthUser.id);
            initializeStaffAuthorizationMonitor();
            initializeRoleBasedControls();
            if (document.body.dataset.page === 'change-password') {
                initializePasswordChangePage();
                return;
            }
            if (
                document.body.dataset.page === 'settings' &&
                typeof settingsInitializeMfa === 'function'
            ) {
                await settingsInitializeMfa();
            }
            await loadAllDatabaseRecords();
        } catch (error) {
            console.error('Could not initialize the authenticated user:', error);
            if (
                error.name === 'AuthSessionMissingError' ||
                error.message === 'Auth session missing' ||
                error.message === 'You are not signed in. Please sign in again.'
            ) {
                window.location.replace('index.html');
                return;
            }
            if (error.message === 'Two-factor verification is required to continue.') {
                return;
            }
            const message = error.message || 'Could not verify your clinic account.';
            appData.patientsError = message;
            appData.appointmentsError = message;
            renderPatientsTable();
            renderDashboardMetrics();
            renderMiniCalendar();
            showToast(message);
        }
    })();
    
    try { initAppointmentControls(); } catch (error) { console.error('Appointment controls failed:', error); }
    try { if (window.lucide) lucide.createIcons(); } catch (error) { console.warn('Icon rendering skipped:', error); }
});