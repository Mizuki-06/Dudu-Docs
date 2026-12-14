import { createClient, type User } from "https://esm.sh/@supabase/supabase-js@2";
import { getAuthenticatedStaffContext } from "../_shared/staff-context.ts";
import {
    getSupabasePublishableKey,
    getSupabaseServiceKey
} from "../_shared/supabase-env.ts";

const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
};

const allowedRoles = ["admin", "clinic_staff", "doctor"];
const allowedStatuses = ["active", "inactive"];
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function respond(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, ...extraHeaders, "Content-Type": "application/json" }
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function cleanText(value: unknown) {
    return typeof value === "string" ? value.trim() : "";
}

function validPassword(value: unknown): value is string {
    return typeof value === "string" &&
        value.length >= 12 &&
        value.length <= 128 &&
        /[a-z]/.test(value) &&
        /[A-Z]/.test(value) &&
        /\d/.test(value);
}

function generateInitialAuthPassword() {
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const randomHex = Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
    return `aA1${randomHex}`;
}

function errorStatus(error: { code?: string; message?: string }) {
    if (error.code === "42501") return 403;
    if (error.code === "P0002") return 404;
    if (error.code === "23505" || error.code === "23514") return 409;
    return 500;
}

function safeRpcError(error: { code?: string }) {
    if (error.code === "42501") {
        return "This action is not permitted for your current clinic account.";
    }
    if (error.code === "P0002") return "Staff profile not found.";
    if (error.code === "23514") return "The last active administrator cannot be demoted or deactivated.";
    if (error.code === "23505") return "This account is already linked to a staff profile.";
    return "Could not save this staff account change.";
}

async function findAuthUserByEmail(
    supabase: ReturnType<typeof createClient>,
    email: string
) {
    let page = 1;
    const perPage = 1000;
    while (true) {
        const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
        if (error) throw error;

        const match = data.users.find(user =>
            String(user.email || "").toLowerCase() === email
        );
        if (match) return match;
        if (data.users.length < perPage) return null;
        page += 1;
    }
}

function getProfileInput(value: unknown) {
    if (!isRecord(value)) throw new Error("A staff profile is required.");

    const fullName = cleanText(value.full_name);
    const email = cleanText(value.email).toLowerCase();
    const role = cleanText(value.role).toLowerCase();
    const specialization = cleanText(value.specialization);
    const status = cleanText(value.status).toLowerCase();

    if (!fullName || fullName.length > 200) {
        throw new Error("Enter a full name of 1 to 200 characters.");
    }
    if (!allowedRoles.includes(role)) throw new Error("Choose a supported staff role.");
    if (!allowedStatuses.includes(status)) throw new Error("Choose Active or Inactive status.");
    if (specialization.length > 200) {
        throw new Error("Specialization must be 200 characters or fewer.");
    }
    if (email && (email.length > 254 || !emailPattern.test(email))) {
        throw new Error("Enter a valid email address.");
    }

    return {
        full_name: fullName,
        email,
        role,
        specialization,
        status
    };
}

async function recordActivity(
    supabase: ReturnType<typeof createClient>,
    actorId: string,
    action: string,
    description: string
) {
    const { error } = await supabase.from("activity_logs").insert({
        auth_user_id: actorId,
        action,
        description
    });
    if (error) {
        console.error("Could not record staff-account activity:", error.message);
        return false;
    }
    return true;
}

async function setAuthBan(
    supabase: ReturnType<typeof createClient>,
    authUserId: string,
    inactive: boolean
) {
    const { error } = await supabase.auth.admin.updateUserById(authUserId, {
        ban_duration: inactive ? "876000h" : "none"
    });
    if (error) {
        console.error("Could not update the linked Auth account ban:", error.message);
        return false;
    }
    return true;
}

async function sendConfirmationEmail(email: string) {
    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const publishableKey = getSupabasePublishableKey();
    const publicAppUrl = Deno.env.get("PUBLIC_APP_URL");
    if (!supabaseUrl || !publishableKey || !publicAppUrl) {
        console.error("Missing Auth email confirmation environment configuration.");
        return false;
    }

    let redirectTo: string;
    try {
        const baseUrl = new URL(publicAppUrl);
        if (baseUrl.protocol !== "https:" && baseUrl.hostname !== "localhost") {
            return false;
        }
        redirectTo = new URL("change-password.html", `${baseUrl.href.replace(/\/+$/, "")}/`).href;
    } catch {
        return false;
    }

    const emailClient = createClient(supabaseUrl, publishableKey, {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
    });
    const { error } = await emailClient.auth.resend({
        type: "signup",
        email,
        options: { emailRedirectTo: redirectTo }
    });
    if (error) {
        console.error("Could not send staff account confirmation email:", error.message);
        return false;
    }
    return true;
}

Deno.serve(async (request: Request) => {
    if (request.method === "OPTIONS") {
        return new Response("ok", { headers: corsHeaders });
    }
    if (request.method !== "POST") return respond({ error: "Method not allowed." }, 405);

    const authorization = request.headers.get("Authorization") || "";
    const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
    if (!tokenMatch) return respond({ error: "Sign in with an administrator account." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = getSupabaseServiceKey();
    const publishableKey = getSupabasePublishableKey();
    if (!supabaseUrl || !serviceRoleKey || !publishableKey) {
        console.error("Missing required Supabase function environment variables.");
        return respond({ error: "Profile service is not configured." }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false }
    });

    const { data: { user }, error: authError } =
        await supabase.auth.getUser(tokenMatch[1]);
    if (authError || !user) {
        return respond({ error: "Your session is invalid. Please sign in again." }, 401);
    }

    let isActiveAdministrator = false;
    try {
        const callerContext = await getAuthenticatedStaffContext(
            supabaseUrl,
            publishableKey,
            tokenMatch[1]
        );
        isActiveAdministrator = callerContext.some(
            context => context.staff_role === "admin"
        );
    } catch (error) {
        console.error(
            "Could not verify profile-service authorization context:",
            error instanceof Error ? error.message : String(error)
        );
        return respond({ error: "Could not verify your clinic account." }, 500);
    }
    if (!isActiveAdministrator) {
        return respond({
            error: "Only active administrators who have completed the required password change can manage staff accounts."
        }, 403);
    }

    let payload: unknown;
    try {
        payload = await request.json();
    } catch {
        return respond({ error: "Request body must be valid JSON." }, 400);
    }
    if (!isRecord(payload)) return respond({ error: "Request body must be a JSON object." }, 400);

    if (payload.action === "list") {
        const { data: staffRecords, error: staffError } = await supabase
            .from("staff")
            .select("staff_id, auth_user_id, full_name, role, status, specialization, must_change_password")
            .order("full_name", { ascending: true });
        if (staffError) {
            console.error("Staff profile list failed:", staffError.message);
            return respond({ error: "Could not load staff profiles." }, 500);
        }

        const userEmails = new Map<string, string>();
        const userIds = new Set<string>();
        let page = 1;
        const perPage = 1000;
        while (true) {
            const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
            if (error) {
                console.error("Could not load staff account emails:", error.message);
                return respond({ error: "Could not load staff account emails." }, 500);
            }
            for (const authUser of data.users) {
                userIds.add(authUser.id);
                if (authUser.email) userEmails.set(authUser.id, authUser.email);
            }
            if (data.users.length < perPage) break;
            page += 1;
        }

        const profiles = (staffRecords || []).map(staff => ({
            staff_id: staff.staff_id,
            full_name: staff.full_name || "",
            role: String(staff.role || "").trim().toLowerCase(),
            status: String(staff.status || "").trim().toLowerCase(),
            specialization: staff.specialization || "",
            email: staff.auth_user_id ? userEmails.get(staff.auth_user_id) || "" : "",
            has_auth_account: Boolean(staff.auth_user_id && userIds.has(staff.auth_user_id)),
            must_change_password: Boolean(staff.must_change_password)
        }));
        return respond({ profiles });
    }

    if (payload.action === "create") {
        const fullName = cleanText(payload.fullName);
        const email = cleanText(payload.email).toLowerCase();
        const role = cleanText(payload.role).toLowerCase();
        const specialization = cleanText(payload.specialization);
        const requestId = cleanText(payload.requestId);

        if (!fullName || fullName.length > 200) {
            return respond({ error: "Enter a full name of 1 to 200 characters." }, 400);
        }
        if (email.length > 254 || !emailPattern.test(email)) {
            return respond({ error: "Enter a valid email address." }, 400);
        }
        if (!allowedRoles.includes(role)) return respond({ error: "Choose a supported staff role." }, 400);
        if (specialization.length > 200) {
            return respond({ error: "Specialization must be 200 characters or fewer." }, 400);
        }
        if (!uuidPattern.test(requestId)) {
            return respond({ error: "A valid account-creation request identifier is required." }, 400);
        }

        let authUser: User | null;
        try {
            authUser = await findAuthUserByEmail(supabase, email);
        } catch (error) {
            console.error(
                "Could not check for a duplicate staff Auth account:",
                error instanceof Error ? error.message : String(error)
            );
            return respond({ error: "Could not verify whether this email is already in use." }, 503);
        }
        let createdAuthUser = false;
        if (authUser) {
            if (authUser.user_metadata?.account_creation_request_id !== requestId) {
                return respond({ error: "An account already uses this email address." }, 409);
            }
            if (
                String(authUser.user_metadata?.full_name || "").trim() !== fullName ||
                String(authUser.app_metadata?.role || "").trim().toLowerCase() !== role
            ) {
                return respond({ error: "This request identifier was already used for a different account." }, 409);
            }
        } else {
            const { data, error } = await supabase.auth.admin.createUser({
                email,
                password: generateInitialAuthPassword(),
                email_confirm: false,
                app_metadata: { role, password_setup_pending: true },
                user_metadata: {
                    full_name: fullName,
                    account_creation_request_id: requestId
                }
            });
            if (error || !data.user) {
                const recovered = await findAuthUserByEmail(supabase, email).catch(searchError => {
                    console.error(
                        "Could not reconcile an ambiguous Auth account creation:",
                        searchError instanceof Error ? searchError.message : String(searchError)
                    );
                    return null;
                });
                if (
                    recovered &&
                    recovered.user_metadata?.account_creation_request_id === requestId &&
                    String(recovered.user_metadata?.full_name || "").trim() === fullName &&
                    String(recovered.app_metadata?.role || "").trim().toLowerCase() === role
                ) {
                    authUser = recovered;
                } else if (recovered) {
                    return respond({ error: "An account already uses this email address." }, 409);
                } else {
                    console.error("Staff Auth account creation did not complete:", error?.message || "No Auth user returned.");
                    return respond({ error: "Account creation could not be confirmed. Retry using the same request." }, 503);
                }
            } else {
                authUser = data.user;
                createdAuthUser = true;
            }
        }

        if (!authUser) {
            return respond({ error: "Could not confirm the new Auth account." }, 503);
        }

        if (
            !authUser.email_confirmed_at &&
            authUser.app_metadata?.password_setup_pending !== true
        ) {
            const { data: setupUser, error: setupFlagError } =
                await supabase.auth.admin.updateUserById(authUser.id, {
                    app_metadata: {
                        ...authUser.app_metadata,
                        role,
                        password_setup_pending: true
                    }
                });
            if (setupFlagError || !setupUser.user) {
                console.error(
                    "Could not mark the new account for email-link password setup:",
                    setupFlagError?.message || "No Auth user returned."
                );
                return respond({
                    error: "The account was created but could not prepare its password setup. Retry this same request.",
                    accountCreated: true
                }, 503);
            }
            authUser = setupUser.user;
        }

        const { data: existingStaff, error: existingStaffError } = await supabase
            .from("staff")
            .select("staff_id, auth_user_id, full_name, role, status, specialization, must_change_password")
            .eq("auth_user_id", authUser.id)
            .maybeSingle();
        if (existingStaffError) {
            console.error("Could not reconcile the staff record after Auth creation:", existingStaffError.message);
            if (createdAuthUser) {
                const { error: cleanupError } = await supabase.auth.admin.deleteUser(authUser.id);
                if (cleanupError) {
                    console.error("Auth cleanup after staff lookup failure also failed:", cleanupError.message);
                }
            }
            return respond({ error: "Could not verify the new staff record." }, 500);
        }

        let staffRecord = existingStaff;
        if (!staffRecord) {
            const { data, error } = await supabase.rpc("admin_create_staff_record", {
                p_actor_user_id: user.id,
                p_auth_user_id: authUser.id,
                p_full_name: fullName,
                p_specialization: specialization,
                p_role: role
            });
            if (error || !data) {
                const { data: reconciled, error: reconciliationError } = await supabase
                    .from("staff")
                    .select("staff_id, auth_user_id, full_name, role, status, specialization, must_change_password")
                    .eq("auth_user_id", authUser.id)
                    .maybeSingle();
                if (!reconciliationError && reconciled) {
                    staffRecord = reconciled;
                } else {
                    if (reconciliationError) {
                        console.error("Could not check for a committed staff record:", reconciliationError.message);
                    }
                    if (createdAuthUser) {
                        const { error: cleanupError } =
                            await supabase.auth.admin.deleteUser(authUser.id);
                        if (cleanupError) {
                            console.error("Auth cleanup after staff record failure also failed:", cleanupError.message);
                            return respond({
                                error: "Staff record creation failed and the new Auth account could not be cleaned up. Contact an administrator."
                            }, 500);
                        }
                    }
                    console.error("Staff record creation failed:", error?.message || "No staff record returned.");
                    return respond({
                        error: error?.code === "23505"
                            ? "This account is already linked to a staff profile."
                            : "Could not create the staff record."
                    }, error ? errorStatus(error) : 500);
                }
            } else {
                staffRecord = Array.isArray(data) ? data[0] : data;
            }
        }

        if (!authUser.email_confirmed_at) {
            const emailSent = await sendConfirmationEmail(email);
            if (!emailSent) {
                return respond({
                    error: "The account was created but its setup email could not be sent. Retry this same request after checking Auth email configuration.",
                    accountCreated: true
                }, 503);
            }
        }

        return respond({
            profile: {
                staff_id: staffRecord.staff_id,
                full_name: staffRecord.full_name,
                role: staffRecord.role,
                status: staffRecord.status,
                specialization: staffRecord.specialization || "",
                email,
                has_auth_account: true,
                must_change_password: true
            },
            confirmationEmailSent: !authUser.email_confirmed_at
        }, existingStaff ? 200 : 201);
    }

    if (payload.action === "update") {
        const staffId = cleanText(payload.staffId);
        if (!/^\d+$/.test(staffId)) {
            return respond({ error: "A valid staff profile ID is required." }, 400);
        }

        let profile: ReturnType<typeof getProfileInput>;
        try {
            profile = getProfileInput(payload.profile);
        } catch (error) {
            return respond({
                error: error instanceof Error ? error.message : "Invalid staff profile."
            }, 400);
        }

        const { data: existing, error: existingError } = await supabase
            .from("staff")
            .select("staff_id, auth_user_id, full_name, role, status, specialization")
            .eq("staff_id", staffId)
            .maybeSingle();
        if (existingError) {
            console.error("Could not load the staff profile to update:", existingError.message);
            return respond({ error: "Could not load this staff profile." }, 500);
        }
        if (!existing) return respond({ error: "Staff profile not found." }, 404);
        if (!existing.auth_user_id && profile.email) {
            return respond({
                error: "This staff profile has no linked sign-in account, so its email cannot be changed."
            }, 400);
        }

        let authUserEmail = "";
        if (existing.auth_user_id) {
            const { data: authData, error: authUserError } =
                await supabase.auth.admin.getUserById(existing.auth_user_id);
            if (authUserError || !authData.user) {
                console.error("Could not load the linked staff sign-in account:", authUserError?.message || "User not found.");
                return respond({ error: "Could not load this staff member's sign-in account." }, 500);
            }
            authUserEmail = authData.user.email || "";
            if (!profile.email) {
                return respond({ error: "A linked sign-in account must have an email address." }, 400);
            }
        }

        if (existing.status === "inactive" && profile.status === "active" && existing.auth_user_id) {
            if (!await setAuthBan(supabase, existing.auth_user_id, false)) {
                return respond({ error: "Could not reactivate the linked sign-in account." }, 503);
            }
        }

        const { data: updatedStaff, error: updateError } = await supabase.rpc(
            "admin_update_staff_profile",
            {
                p_actor_user_id: user.id,
                p_staff_id: Number(staffId),
                p_full_name: profile.full_name,
                p_specialization: profile.specialization || null,
                p_role: profile.role,
                p_status: profile.status
            }
        );
        if (updateError || !updatedStaff) {
            console.error("Staff profile update failed:", updateError?.message || "No row returned.");
            return respond({
                error: updateError ? safeRpcError(updateError) : "Could not save this staff profile."
            }, updateError ? errorStatus(updateError) : 500);
        }

        let email = authUserEmail;
        if (existing.auth_user_id) {
            const { data: authData, error: authUpdateError } =
                await supabase.auth.admin.updateUserById(existing.auth_user_id, {
                    app_metadata: { role: updatedStaff.role }
                });
            if (authUpdateError) {
                console.error("Staff role changed but Auth role metadata synchronization failed:", authUpdateError.message);
                return respond({
                    error: "The staff role was saved, but Auth role metadata could not be synchronized. Retry saving the profile."
                }, 503);
            }

            if (profile.email.toLowerCase() !== authUserEmail.toLowerCase()) {
                const { data: emailData, error: emailError } =
                    await supabase.auth.admin.updateUserById(existing.auth_user_id, {
                        email: profile.email
                    });
                if (emailError) {
                    console.error("Staff sign-in email update failed:", emailError.message);
                    return respond({
                        error: "Could not update the sign-in email. The address must be valid and unused; email confirmation may be required."
                    }, 400);
                }
                email = emailData.user.email || profile.email;
            }
        }

        if (existing.status !== "inactive" && updatedStaff.status === "inactive" && existing.auth_user_id) {
            const banned = await setAuthBan(supabase, existing.auth_user_id, true);
            if (!banned) {
                return respond({
                    error: "The staff record is inactive, so protected access is blocked, but the linked Auth account could not be banned."
                }, 503);
            }
        }

        return respond({
            profile: {
                staff_id: updatedStaff.staff_id,
                full_name: updatedStaff.full_name || "",
                role: String(updatedStaff.role || "").trim().toLowerCase(),
                status: String(updatedStaff.status || "").trim().toLowerCase(),
                specialization: updatedStaff.specialization || "",
                email,
                has_auth_account: Boolean(existing.auth_user_id)
            }
        });
    }

    if (payload.action === "deactivate" || payload.action === "reactivate") {
        const staffId = cleanText(payload.staffId);
        if (!/^\d+$/.test(staffId)) {
            return respond({ error: "A valid staff profile ID is required." }, 400);
        }
        const { data: target, error: targetError } = await supabase
            .from("staff")
            .select("staff_id, auth_user_id, full_name, role, status")
            .eq("staff_id", staffId)
            .maybeSingle();
        if (targetError) {
            console.error("Could not load the staff account:", targetError.message);
            return respond({ error: "Could not load this staff account." }, 500);
        }
        if (!target) return respond({ error: "Staff profile not found." }, 404);
        if (!target.auth_user_id) {
            return respond({ error: "This staff profile has no linked sign-in account." }, 400);
        }

        const status = payload.action === "deactivate" ? "inactive" : "active";
        const { data: authData, error: authUserError } =
            await supabase.auth.admin.getUserById(target.auth_user_id);
        if (authUserError || !authData.user) {
            console.error("Could not load the linked staff Auth account:", authUserError?.message || "User not found.");
            return respond({ error: "Could not load the linked sign-in account." }, 500);
        }

        if (status === "inactive") {
            const today = new Intl.DateTimeFormat("en-CA", {
                timeZone: "Asia/Manila",
                year: "numeric",
                month: "2-digit",
                day: "2-digit"
            }).format(new Date());
            const { data: upcoming, error: upcomingError } = await supabase
                .from("appointments")
                .select("id")
                .eq("staff_id", target.staff_id)
                .gte("appointment_date", today);
            if (upcomingError) {
                console.error("Could not check upcoming doctor appointments:", upcomingError.message);
                return respond({ error: "Could not check upcoming appointments; the account was not deactivated." }, 500);
            }
            const upcomingAppointmentCount = (upcoming || []).length;
            if (upcomingAppointmentCount > 0 && payload.confirmUpcomingAppointments !== true) {
                return respond({
                    error: "This doctor has upcoming appointments. Review them before confirming deactivation.",
                    confirmationRequired: true,
                    upcomingAppointmentCount
                }, 409);
            }
        }

        if (status === "active" && !await setAuthBan(supabase, target.auth_user_id, false)) {
            return respond({ error: "Could not remove the linked Auth account ban." }, 503);
        }

        const { data: updated, error: statusError } = await supabase.rpc("admin_set_staff_status", {
            p_actor_user_id: user.id,
            p_staff_id: Number(staffId),
            p_status: status
        });
        if (statusError || !updated) {
            console.error("Staff account status update failed:", statusError?.message || "No row returned.");
            return respond({
                error: statusError ? safeRpcError(statusError) : "Could not update this account status."
            }, statusError ? errorStatus(statusError) : 500);
        }

        if (status === "inactive") {
            const banned = await setAuthBan(supabase, target.auth_user_id, true);
            if (!banned) {
                return respond({
                    error: "The staff record is inactive, so protected access is blocked, but the linked Auth account could not be banned."
                }, 503);
            }
        }

        return respond({
            profile: {
                staff_id: updated.staff_id,
                full_name: updated.full_name || "",
                role: updated.role,
                status: updated.status,
                specialization: updated.specialization || "",
                email: authData.user.email || "",
                has_auth_account: true
            }
        });
    }

    if (payload.action === "reset-password") {
        const staffId = cleanText(payload.staffId);
        const temporaryPassword = payload.temporaryPassword;
        if (!/^\d+$/.test(staffId)) {
            return respond({ error: "A valid staff profile ID is required." }, 400);
        }
        if (!validPassword(temporaryPassword)) {
            return respond({
                error: "Temporary passwords must be 12 to 128 characters and include uppercase, lowercase, and numeric characters."
            }, 400);
        }

        const { data: target, error: targetError } = await supabase
            .from("staff")
            .select("staff_id, auth_user_id, full_name, role, status")
            .eq("staff_id", staffId)
            .maybeSingle();
        if (targetError) {
            console.error("Could not load staff account for password reset:", targetError.message);
            return respond({ error: "Could not load this staff account." }, 500);
        }
        if (!target || !target.auth_user_id) {
            return respond({ error: "This staff profile has no linked sign-in account." }, 404);
        }

        const operationId = crypto.randomUUID();
        const { data: operationStarted, error: operationError } = await supabase.rpc(
            "begin_staff_password_operation",
            {
                p_actor_user_id: user.id,
                p_auth_user_id: target.auth_user_id,
                p_operation_id: operationId,
                p_operation_kind: "password_reset"
            }
        );
        if (operationError) {
            console.error("Could not reserve the staff password-reset operation:", operationError.message);
            return respond({
                error: safeRpcError(operationError)
            }, errorStatus(operationError));
        }
        if (!operationStarted) {
            return respond({
                error: "Another password operation is already in progress for this account. Try again shortly."
            }, 409);
        }

        try {
            const { data: prepared, error: prepareError } = await supabase.rpc(
                "admin_require_staff_password_change",
                { p_actor_user_id: user.id, p_staff_id: Number(staffId) }
            );
            if (prepareError || !prepared) {
                console.error("Could not require a temporary password change:", prepareError?.message || "No row returned.");
                return respond({
                    error: prepareError?.message || "Could not prepare this password reset."
                }, prepareError ? errorStatus(prepareError) : 500);
            }

            const { error: passwordError } = await supabase.auth.admin.updateUserById(
                target.auth_user_id,
                { password: temporaryPassword }
            );
            if (passwordError) {
                console.error("Temporary password reset failed; the account remains restricted:", passwordError.message);
                return respond({
                    error: "Could not reset the password. This account remains restricted; retry the reset or contact an administrator."
                }, 503);
            }

            if (!await recordActivity(
                supabase,
                user.id,
                "Temporary password reset",
                `Reset the temporary password for staff_id=${target.staff_id}.`
            )) {
                return respond({
                    error: "The temporary password was reset and the account remains restricted, but the action could not be audited."
                }, 500);
            }

            return respond({ success: true, must_change_password: true });
        } finally {
            try {
                const { data: released, error: releaseError } = await supabase.rpc(
                    "finish_staff_password_operation",
                    {
                        p_auth_user_id: target.auth_user_id,
                        p_operation_id: operationId
                    }
                );
                if (releaseError || !released) {
                    console.error(
                        "Could not release the staff password-reset operation lock:",
                        releaseError?.message || "No operation lock was released."
                    );
                }
            } catch (error) {
                console.error("Could not release the staff password-reset operation lock:", error);
            }
        }
    }

    return respond({ error: "Unsupported profile operation." }, 400);
});
