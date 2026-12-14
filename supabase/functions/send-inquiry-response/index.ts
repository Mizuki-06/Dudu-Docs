import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import {
    getAuthenticatedStaffContext,
    type AuthenticatedStaffContext
} from "../_shared/staff-context.ts";
import {
    getSupabasePublishableKey,
    getSupabaseServiceKey
} from "../_shared/supabase-env.ts";

const corsHeaders = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS"
};

function respond(body: unknown, status = 200) {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
    });
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function encodeBase64(bytes: Uint8Array) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
    }
    return btoa(binary);
}

function encodeBase64Url(value: string) {
    return encodeBase64(new TextEncoder().encode(value))
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/g, "");
}

function createRawEmail(sender: string, recipient: string, subject: string, body: string) {
    const encodedSubject = encodeBase64(new TextEncoder().encode(subject));
    const encodedBody = encodeBase64(
        new TextEncoder().encode(body.replace(/\r?\n/g, "\r\n"))
    ).match(/.{1,76}/g)?.join("\r\n") || "";
    const mimeMessage = [
        `From: ${sender}`,
        `To: ${recipient}`,
        `Subject: =?UTF-8?B?${encodedSubject}?=`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: base64",
        "",
        encodedBody
    ].join("\r\n");
    return encodeBase64Url(mimeMessage);
}

function getGmailEndpoints(supabaseUrl: string) {
    const mockUrl = Deno.env.get("GMAIL_MOCK_URL");
    if (!mockUrl) {
        return {
            token: "https://oauth2.googleapis.com/token",
            identity: "https://openidconnect.googleapis.com/v1/userinfo",
            send: "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
        };
    }

    const localSupabaseHosts = ["kong", "localhost", "127.0.0.1"];
    const localMockHosts = ["host.docker.internal", "localhost", "127.0.0.1", "::1"];
    const supabaseHost = new URL(supabaseUrl).hostname.toLowerCase();
    const mockBase = new URL(mockUrl);
    if (
        !localSupabaseHosts.includes(supabaseHost) ||
        mockBase.protocol !== "http:" ||
        !localMockHosts.includes(mockBase.hostname.toLowerCase()) ||
        mockBase.username ||
        mockBase.password ||
        mockBase.search ||
        mockBase.hash
    ) {
        throw new Error("GMAIL_MOCK_URL is only permitted for local Supabase and loopback mock hosts.");
    }
    if (!mockBase.pathname.endsWith("/")) mockBase.pathname += "/";

    return {
        token: new URL("oauth/token", mockBase).href,
        identity: new URL("userinfo", mockBase).href,
        send: new URL("messages/send", mockBase).href
    };
}

async function updateResponseAttempt(
    supabase: ReturnType<typeof createClient>,
    requestId: string,
    values: Record<string, unknown>
): Promise<boolean> {
    const { data, error } = await supabase
        .from("inquiry_responses")
        .update(values)
        .eq("request_id", requestId)
        .select("request_id")
        .maybeSingle();
    if (error) {
        console.error("Could not update inquiry email response state:", error.message);
        return false;
    }
    if (!data) {
        console.error("Could not update inquiry email response state: no matching attempt was found.");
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
    if (!tokenMatch) return respond({ error: "Sign in with an authorized clinic account." }, 401);

    const supabaseUrl = Deno.env.get("SUPABASE_URL");
    const serviceRoleKey = getSupabaseServiceKey();
    const publishableKey = getSupabasePublishableKey();
    if (!supabaseUrl || !serviceRoleKey || !publishableKey) {
        console.error("Missing required Supabase function environment variables.");
        return respond({ error: "Email service is not configured." }, 500);
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
        auth: { autoRefreshToken: false, persistSession: false }
    });

    const { data: { user }, error: authError } = await supabase.auth.getUser(tokenMatch[1]);
    if (authError || !user) {
        return respond({ error: "Your session is invalid. Please sign in again." }, 401);
    }

    let staffContext: AuthenticatedStaffContext[];
    try {
        staffContext = await getAuthenticatedStaffContext(
            supabaseUrl,
            publishableKey,
            tokenMatch[1]
        );
    } catch (error) {
        console.error(
            "Could not verify inquiry email authorization context:",
            error instanceof Error ? error.message : String(error)
        );
        return respond({ error: "Could not verify your clinic account." }, 500);
    }

    const staff = staffContext[0];
    const role = staff?.staff_role.trim().toLowerCase() || "";
    if (!staff || !["admin", "clinic_staff"].includes(role)) {
        return respond({
            error: "Only admins and clinic staff with a current, fully authorized session can send inquiry replies."
        }, 403);
    }

    let payload: unknown;
    try {
        payload = await request.json();
    } catch {
        return respond({ error: "Request body must be valid JSON." }, 400);
    }
    if (!isRecord(payload)) return respond({ error: "Request body must be a JSON object." }, 400);

    const inquiryId = String(payload.inquiryId || "").trim();
    const requestId = String(payload.requestId || "").trim();
    const responseBody = typeof payload.message === "string" ? payload.message.trim() : "";
    if (!inquiryId || inquiryId.length > 128) {
        return respond({ error: "A valid inquiry is required." }, 400);
    }
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(requestId)) {
        return respond({ error: "A valid request identifier is required." }, 400);
    }
    if (!responseBody || responseBody.length > 10000) {
        return respond({ error: "Enter a reply of 1 to 10,000 characters." }, 400);
    }

    const { data: inquiry, error: inquiryError } = await supabase
        .from("inquiries")
        .select("inquiry_id, email, subject")
        .eq("inquiry_id", inquiryId)
        .maybeSingle();
    if (inquiryError) {
        console.error("Could not load inquiry for email reply:", inquiryError.message);
        return respond({ error: "Could not load this inquiry." }, 500);
    }
    if (!inquiry) return respond({ error: "Inquiry not found." }, 404);

    const recipient = String(inquiry.email || "").trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
        return respond({ error: "This inquiry does not have a valid patient email address." }, 400);
    }

    const { data: existingAttempt, error: existingAttemptError } = await supabase
        .from("inquiry_responses")
        .select("inquiry_id, response_body, delivery_status, sent_at")
        .eq("request_id", requestId)
        .maybeSingle();
    if (existingAttemptError) {
        console.error("Could not check inquiry email request status:", existingAttemptError.message);
        return respond({ error: "Could not check the email request status." }, 500);
    }
    if (existingAttempt) {
        if (
            String(existingAttempt.inquiry_id) !== String(inquiry.inquiry_id) ||
            existingAttempt.response_body !== responseBody
        ) {
            return respond({ error: "This request identifier was already used for a different reply." }, 409);
        }
        if (existingAttempt.delivery_status === "sent") {
            return respond({ sent: true, alreadySent: true, sentAt: existingAttempt.sent_at });
        }
        const attemptStatus = existingAttempt.delivery_status === "failed" ? "failed" : "sending";
        return respond({
            error: existingAttempt.delivery_status === "sending"
                ? "This reply is already being processed. Check its status before trying again."
                : "This reply attempt failed. Start a new send attempt to retry.",
            attemptStatus
        }, 409);
    }

    const sender = String(Deno.env.get("GMAIL_SENDER_EMAIL") || "").trim().toLowerCase();
    const clientId = Deno.env.get("GMAIL_CLIENT_ID");
    const clientSecret = Deno.env.get("GMAIL_CLIENT_SECRET");
    const refreshToken = Deno.env.get("GMAIL_REFRESH_TOKEN");
    if (
        !sender ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(sender) ||
        !clientId ||
        !clientSecret ||
        !refreshToken
    ) {
        console.error("Gmail OAuth Function secrets are missing or invalid.");
        return respond({ error: "Gmail sending is not configured. Contact an administrator." }, 503);
    }

    let gmailEndpoints: ReturnType<typeof getGmailEndpoints>;
    try {
        gmailEndpoints = getGmailEndpoints(supabaseUrl);
    } catch (error) {
        console.error("Gmail mock configuration is invalid:", error);
        return respond({ error: "Gmail sending is not configured safely." }, 500);
    }

    const rawSubject = String(inquiry.subject || "Your inquiry to Baby Dudu Docs")
        .replace(/[\r\n]+/g, " ")
        .trim()
        .slice(0, 900);
    const subject = /^re:/i.test(rawSubject) ? rawSubject : `Re: ${rawSubject}`;

    const { error: reservationError } = await supabase
        .from("inquiry_responses")
        .insert({
            request_id: requestId,
            inquiry_id: inquiry.inquiry_id,
            response_body: responseBody,
            recipient_email: recipient,
            sender_email: sender,
            sent_by: user.id,
            delivery_status: "sending"
        });
    if (reservationError) {
        if (reservationError.code === "23505") {
            return respond({ error: "This reply is already being processed. Refresh before retrying." }, 409);
        }
        console.error("Could not reserve inquiry email request:", reservationError.message);
        return respond({ error: "Could not prepare this email reply." }, 500);
    }

    const failAttempt = async (message: string, statusCode: number) => {
        let failureRecorded = false;
        try {
            failureRecorded = await updateResponseAttempt(
                supabase,
                requestId,
                { delivery_status: "failed" }
            );
        } catch (error) {
            console.error("Could not confirm inquiry email attempt failure:", error);
        }
        return respond({
            error: message,
            attemptStatus: failureRecorded ? "failed" : "unknown"
        }, statusCode);
    };

    let accessToken: string;
    try {
        const tokenResponse = await fetch(gmailEndpoints.token, {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
                client_id: clientId,
                client_secret: clientSecret,
                refresh_token: refreshToken,
                grant_type: "refresh_token"
            })
        });
        const tokenPayload = await tokenResponse.json();
        if (!tokenResponse.ok || typeof tokenPayload.access_token !== "string") {
            console.error("Google OAuth token refresh failed with status:", tokenResponse.status);
            return await failAttempt("Gmail authorization failed. Contact an administrator.", 502);
        }
        accessToken = tokenPayload.access_token;
    } catch (error) {
        console.error("Google OAuth token refresh request failed:", error);
        return await failAttempt("Could not connect to Google for email authorization.", 502);
    }

    let gmailSendConfirmed = false;
    let sentAt = "";
    try {
        const identityResponse = await fetch(
            gmailEndpoints.identity,
            { headers: { Authorization: `Bearer ${accessToken}` } }
        );
        if (!identityResponse.ok) {
            console.error("Could not verify the authorized Google account:", identityResponse.status);
            return await failAttempt(
                "Google could not verify the clinic Gmail account. Reauthorize with the openid and email scopes, then update the refresh token.",
                503
            );
        }
        const identity = await identityResponse.json();
        if (
            String(identity.email || "").toLowerCase() !== sender ||
            identity.email_verified !== true
        ) {
            return await failAttempt(
                "The configured Gmail sender does not match the authorized clinic account.",
                503
            );
        }

        let gmailResponse: Response;
        try {
            gmailResponse = await fetch(
                gmailEndpoints.send,
                {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        raw: createRawEmail(sender, recipient, subject, responseBody)
                    })
                }
            );
        } catch (error) {
            console.error("Gmail send request outcome is unknown:", error);
            return respond({
                error: "Could not confirm whether Gmail sent this email. Keep this request ID before retrying.",
                attemptStatus: "unknown"
            }, 502);
        }
        if (!gmailResponse.ok) {
            if (gmailResponse.status === 408 || gmailResponse.status >= 500) {
                console.error("Gmail API returned an ambiguous status for the send request:", gmailResponse.status);
                return respond({
                    error: "Gmail did not confirm whether it sent this email. Keep this request ID before retrying.",
                    attemptStatus: "unknown"
                }, 502);
            }
            console.error("Gmail API rejected the send request with status:", gmailResponse.status);
            return await failAttempt("Gmail could not send this email. Your reply has been preserved.", 502);
        }

        gmailSendConfirmed = true;
        sentAt = new Date().toISOString();
        let gmailMessageId: string | null = null;
        try {
            const sentMessage = await gmailResponse.json();
            gmailMessageId = typeof sentMessage?.id === "string" ? sentMessage.id : null;
        } catch (error) {
            console.error("Gmail accepted the email, but its message ID could not be read:", error);
        }

        const { error: historyError } = await supabase
            .from("inquiry_responses")
            .update({
                delivery_status: "sent",
                gmail_message_id: gmailMessageId,
                sent_at: sentAt
            })
            .eq("request_id", requestId);
        if (historyError) {
            console.error("Email was sent, but response history could not be updated:", historyError.message);
            return respond({
                sent: true,
                sentAt,
                warning: "Email was sent, but its history could not be finalized. Do not resend this message."
            });
        }

        const { data: updatedInquiry, error: statusError } = await supabase
            .from("inquiries")
            .update({
                response_status: "responded",
                responded_at: sentAt
            })
            .eq("inquiry_id", inquiry.inquiry_id)
            .select("inquiry_id")
            .maybeSingle();
        if (statusError || !updatedInquiry) {
            console.error(
                "Email was sent and recorded, but inquiry response status could not be updated:",
                statusError?.message || "Inquiry update returned no row."
            );
            return respond({
                sent: true,
                sentAt,
                warning: "Email was sent and recorded, but the inquiry status could not be updated."
            });
        }

        return respond({ sent: true, sentAt });
    } catch (error) {
        if (gmailSendConfirmed) {
            console.error("Gmail accepted the email, but response processing failed:", error);
            return respond({
                sent: true,
                sentAt,
                warning: "Email was sent, but response processing could not be finalized. Do not resend this message."
            });
        }
        console.error("Gmail send request failed:", error);
        return await failAttempt("Could not complete the Gmail send request. Your reply has been preserved.", 502);
    }
});
