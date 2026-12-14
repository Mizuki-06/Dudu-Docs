import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { currentUserMfaIsSatisfied } from "../_shared/staff-context.ts";
import {
    getSupabasePublishableKey,
    getSupabaseServiceKey
} from "../_shared/supabase-env.ts";

const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function respond(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, ...extraHeaders, "Content-Type": "application/json" }
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function validPassword(value: unknown): value is string {
    return typeof value === "string" &&
        value.length >= 12 &&
        value.length <= 128 &&
        /[a-z]/.test(value) &&
        /[A-Z]/.test(value) &&
        /\d/.test(value);
}

function getTokenSessionId(accessToken: string): string | null {
    try {
        const encodedPayload = accessToken.split(".")[1];
        if (!encodedPayload) return null;
        const base64 = encodedPayload.replace(/-/g, "+").replace(/_/g, "/");
        const payload: unknown = JSON.parse(
            atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))
        );
        if (!isRecord(payload)) return null;
        const sessionId = payload.session_id;
        return typeof sessionId === "string" &&
            /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(sessionId)
            ? sessionId
            : null;
    } catch {
        return null;
    }
}

Deno.serve(async (request: Request) => {
    if (request.method === "OPTIONS") {
        return new Response("ok", { headers: corsHeaders });
    }
    if (request.method !== "POST") return respond({ error: "Method not allowed." }, 405);

    const authorization = request.headers.get("Authorization") || "";
    const tokenMatch = authorization.match(/^Bearer\s+(.+)$/i);
    if (!tokenMatch) return respond({ error: "Sign in before changing your password." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = getSupabaseServiceKey();
    const publishableKey = getSupabasePublishableKey();
    if (!supabaseUrl || !serviceRoleKey || !publishableKey) {
        console.error("Missing required password-change function environment variables.");
        return respond({ error: "Password change is not configured." }, 500);
    }

    const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false }
    });
    const { data: { user }, error: authError } =
        await serviceClient.auth.getUser(tokenMatch[1]);
    if (authError || !user || !user.email) {
        return respond({ error: "Your session is invalid. Sign in again." }, 401);
    }

    const { data: staff, error: staffError } = await serviceClient
        .from("staff")
        .select("staff_id, full_name, role, status, must_change_password")
        .eq("auth_user_id", user.id)
        .maybeSingle();
    if (staffError) {
        console.error("Could not verify password-change staff record:", staffError.message);
        return respond({ error: "Could not verify your clinic account." }, 500);
    }
    if (!staff || staff.status !== "active") {
        return respond({ error: "This clinic account is inactive or unregistered." }, 403);
    }
    if (staff.must_change_password !== true) {
        return respond({ error: "This account does not require a mandatory password change." }, 409);
    }
    const sessionId = getTokenSessionId(tokenMatch[1]);
    if (!sessionId) {
        return respond({ error: "This session is no longer current. Sign in again." }, 401);
    }
    const userClient = createClient(supabaseUrl, publishableKey, {
        auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
        global: { headers: { Authorization: `Bearer ${tokenMatch[1]}` } }
    });
    const { data: currentSession, error: sessionError } =
        await userClient.rpc("current_auth_session_is_current");
    if (sessionError) {
        console.error("Could not verify the current Auth session:", sessionError.message);
        return respond({ error: "Could not verify your sign-in session." }, 503);
    }
    if (currentSession !== true) {
        return respond({ error: "This session is no longer current. Sign in again." }, 401);
    }

    let mfaSatisfied = false;
    try {
        mfaSatisfied = await currentUserMfaIsSatisfied(
            supabaseUrl,
            publishableKey,
            tokenMatch[1]
        );
    } catch (error) {
        console.error(
            "Could not verify password-change MFA assurance:",
            error instanceof Error ? error.message : String(error)
        );
        return respond({ error: "Could not verify your security requirements." }, 503);
    }
    if (!mfaSatisfied) {
        return respond({ error: "Complete your MFA challenge before changing your password." }, 403);
    }

    let payload: unknown;
    try {
        payload = await request.json();
    } catch {
        return respond({ error: "Request body must be valid JSON." }, 400);
    }
    if (!isRecord(payload)) return respond({ error: "Request body must be a JSON object." }, 400);

    const setupWithEmailLink = payload.setupWithEmailLink === true;
    if (
        setupWithEmailLink &&
        (!user.email_confirmed_at || user.app_metadata?.password_setup_pending !== true)
    ) {
        return respond({ error: "This account cannot use email-link password setup." }, 403);
    }

    const currentPassword = payload.currentPassword;
    const newPassword = payload.newPassword;
    if (!setupWithEmailLink && (typeof currentPassword !== "string" || !currentPassword)) {
        return respond({ error: "Enter your current temporary password." }, 400);
    }
    if (!validPassword(newPassword)) {
        return respond({
            error: "The new password must be 12 to 128 characters and include uppercase, lowercase, and numeric characters."
        }, 400);
    }
    if (!setupWithEmailLink && newPassword === currentPassword) {
        return respond({ error: "Choose a new password different from your temporary password." }, 400);
    }

    const operationId = crypto.randomUUID();
    const { data: operationStarted, error: operationError } =
        await serviceClient.rpc("begin_staff_password_operation", {
            p_actor_user_id: user.id,
            p_auth_user_id: user.id,
            p_operation_id: operationId,
            p_operation_kind: "password_change",
            p_session_id: sessionId
        });
    if (operationError) {
        console.error("Could not reserve the password-change operation:", operationError.message);
        return respond({ error: "Could not safely start the password change." }, 503);
    }
    if (!operationStarted) {
        return respond({
            error: "Another password operation is already in progress. Try again shortly."
        }, 409);
    }

    try {
        if (!setupWithEmailLink) {
            if (typeof currentPassword !== "string") {
                return respond({ error: "Enter your current temporary password." }, 400);
            }
            const { data: canAttempt, error: rateLimitError } = await serviceClient.rpc(
                "consume_password_verification_attempt",
                { p_auth_user_id: user.id }
            );
            if (rateLimitError) {
                console.error("Could not apply password-verification rate limit:", rateLimitError.message);
                return respond({ error: "Could not verify your current password right now." }, 503);
            }
            if (canAttempt !== true) {
                return respond(
                    { error: "Too many password verification attempts. Wait 15 minutes before trying again." },
                    429,
                    { "Retry-After": "900" }
                );
            }

            const verificationClient = createClient(supabaseUrl, publishableKey, {
                auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
            });
            let verified = false;
            try {
                const { data, error } = await verificationClient.auth.signInWithPassword({
                    email: user.email,
                    password: currentPassword
                });
                if (error) {
                    return respond(
                        { error: "The current temporary password could not be verified." },
                        Number(error.status) >= 500 ? 503 : 400
                    );
                }
                if (!data.user || data.user.id !== user.id) {
                    return respond({ error: "The verified account does not match your signed-in account." }, 401);
                }
                verified = true;
            } finally {
                const { error: signOutError } =
                    await verificationClient.auth.signOut({ scope: "local" });
                if (signOutError) {
                    console.error("Could not clear the temporary verification session from memory:", signOutError.message);
                }
            }
            if (!verified) return respond({ error: "The current password could not be verified." }, 401);
        }

        const passwordUpdate = user.app_metadata?.password_setup_pending === true
            ? {
                password: newPassword,
                app_metadata: {
                    ...user.app_metadata,
                    password_setup_pending: false
                }
            }
            : { password: newPassword };
        const { error: passwordError } = await serviceClient.auth.admin.updateUserById(
            user.id,
            passwordUpdate
        );
        if (passwordError) {
            console.error("Supabase Auth rejected the password change:", passwordError.message);
            return respond({ error: "Could not update the password. Your account remains restricted." }, 400);
        }

        const { error: completionError } = await serviceClient.rpc(
            "complete_staff_password_change",
            { p_auth_user_id: user.id }
        );
        if (completionError) {
            console.error("Password updated but the mandatory-change flag could not be cleared:", completionError.message);
            return respond({
                error: "Your password was updated, but setup could not be completed. Sign out, sign in with your new password, then complete the required password change again."
            }, 503);
        }

        try {
            const { error: revokeError } =
                await serviceClient.auth.admin.signOut(tokenMatch[1], "global");
            if (revokeError) {
                console.error(
                    "Password changed; database session freshness checks block existing sessions, but Auth session revocation failed:",
                    revokeError.message
                );
            }
        } catch (error) {
            console.error(
                "Password changed; database session freshness checks block existing sessions, but Auth session revocation failed:",
                error
            );
        }

        return respond({
            success: true,
            requireFreshLogin: true,
            message: "Your password was changed successfully. Sign in again to continue."
        });
    } finally {
        try {
            const { data: released, error: releaseError } =
                await serviceClient.rpc("finish_staff_password_operation", {
                    p_auth_user_id: user.id,
                    p_operation_id: operationId
                });
            if (releaseError || !released) {
                console.error(
                    "Could not release the password-change operation lock:",
                    releaseError?.message || "No operation lock was released."
                );
            }
        } catch (error) {
            console.error("Could not release the password-change operation lock:", error);
        }
    }
});
