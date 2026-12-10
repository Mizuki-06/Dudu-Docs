import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

export type AuthenticatedStaffContext = {
    staff_id: number | string;
    staff_role: string;
};

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function isAuthenticatedStaffContext(value: unknown): value is AuthenticatedStaffContext {
    if (!isRecord(value)) return false;
    return (
        (typeof value.staff_id === "number" || typeof value.staff_id === "string") &&
        typeof value.staff_role === "string"
    );
}

function createUserClient(
    supabaseUrl: string,
    publishableKey: string,
    accessToken: string
) {
    return createClient(supabaseUrl, publishableKey, {
        auth: {
            autoRefreshToken: false,
            persistSession: false,
            detectSessionInUrl: false
        },
        global: {
            headers: { Authorization: `Bearer ${accessToken}` }
        }
    });
}

export async function getAuthenticatedStaffContext(
    supabaseUrl: string,
    publishableKey: string,
    accessToken: string
): Promise<AuthenticatedStaffContext[]> {
    const userClient = createUserClient(supabaseUrl, publishableKey, accessToken);
    const { data, error } = await userClient.rpc("current_authenticated_staff_context");
    if (error) throw error;
    if (!Array.isArray(data)) return [];
    return data.filter(isAuthenticatedStaffContext);
}

export async function currentUserMfaIsSatisfied(
    supabaseUrl: string,
    publishableKey: string,
    accessToken: string
): Promise<boolean> {
    const userClient = createUserClient(supabaseUrl, publishableKey, accessToken);
    const { data, error } = await userClient.rpc("current_user_mfa_satisfied");
    if (error) throw error;
    return data === true;
}
