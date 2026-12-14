const LOCAL_SUPABASE_URL = "http://127.0.0.1:54321";
const LOCAL_SUPABASE_KEY =
    "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const PRODUCTION_SUPABASE_URL = "https://xqgyzdezqemmjybntkpw.supabase.co";
const PRODUCTION_SUPABASE_KEY = "sb_publishable_a79jfX4a3xrGAClerGQitg_KWnJWduA";

const hostname = window.location.hostname.toLowerCase();
let supabaseEnvironment;

if (hostname === "localhost" || hostname === "127.0.0.1") {
    supabaseEnvironment = {
        url: LOCAL_SUPABASE_URL,
        key: LOCAL_SUPABASE_KEY,
        authStorageKey: "babydududocs-local-auth-token"
    };
} else if (hostname === "mizuki-06.github.io") {
    supabaseEnvironment = {
        url: PRODUCTION_SUPABASE_URL,
        key: PRODUCTION_SUPABASE_KEY,
        authStorageKey: "sb-xqgyzdezqemmjybntkpw-auth-token"
    };
} else {
    throw new Error(
        `Unsupported application hostname "${hostname}"; refusing to select a Supabase environment.`
    );
}

const db = window.supabase.createClient(
    supabaseEnvironment.url,
    supabaseEnvironment.key,
    { auth: { storageKey: supabaseEnvironment.authStorageKey } }
);