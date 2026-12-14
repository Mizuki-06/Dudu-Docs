function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function getDefaultKeyFromMap(variableName: string): string | null {
    const rawValue = Deno.env.get(variableName);
    if (!rawValue) return null;

    try {
        const keyMap: unknown = JSON.parse(rawValue);
        if (isRecord(keyMap) && typeof keyMap.default === "string") {
            return keyMap.default;
        }
    } catch (error) {
        console.error(`Could not parse ${variableName}:`, error);
    }

    return null;
}

export function getSupabaseServiceKey(): string | null {
    return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ||
        Deno.env.get("SUPABASE_SECRET_KEY") ||
        getDefaultKeyFromMap("SUPABASE_SECRET_KEYS");
}

export function getSupabasePublishableKey(): string | null {
    return Deno.env.get("SUPABASE_ANON_KEY") ||
        Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ||
        getDefaultKeyFromMap("SUPABASE_PUBLISHABLE_KEYS");
}
