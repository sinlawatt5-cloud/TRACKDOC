// Staff account creation uses the Edge runtime's server-only Auth Admin credential.
const db = Deno.env.get("SUPABASE_URL")!;
const service = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const publicKey = Deno.env.get("SUPABASE_ANON_KEY")!;
const site = "https://trackdoc-dispatch-ledger.gamezakub012.chatgpt.site";
const result = (code: number, payload: unknown = {}) => Response.json(payload, {
  status: code, headers: { "Cache-Control": "no-store" },
});
const send = (path: string, token: string, body?: unknown, key = publicKey) => fetch(db + path, {
  method: body ? "POST" : "GET",
  headers: { apikey: key, Authorization: "Bearer " + token, "Content-Type": "application/json" },
  body: body ? JSON.stringify(body) : undefined,
});
Deno.serve(async (request) => {
  if (request.method !== "POST") return result(405);
  const token = request.headers.get("Authorization")?.match(/^Bearer (\S+)$/)?.[1];
  if (!token) return result(401);
  try {
    const session = await send("/auth/v1/user", token);
    if (!session.ok) return result(401);
    const { id } = await session.json();
    const account = await send("/rest/v1/staff_profiles?select=role,active&user_id=eq." + encodeURIComponent(id), token);
    if (!account.ok) return result(503);
    const [staff] = await account.json();
    if (!staff?.active || staff.role !== "admin") return result(403);
    const raw = await request.text();
    if (raw.length > 1000) return result(400);
    const { email, name, role, password, mode = "invite" } = JSON.parse(raw);
    if (typeof email !== "string" || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      (name !== undefined && (typeof name !== "string" || name.length > 120)) ||
      !["cs", "shipping", "admin"].includes(role) || !["create", "invite"].includes(mode)) return result(400);

    if (mode === "create") {
      if (typeof password !== "string" || password.length < 12 || new TextEncoder().encode(password).length > 72) return result(400);
      const fullName = name?.trim() || email.split("@")[0].slice(0, 120);
      // The database trigger assigns the role and creates the audit event in the Auth transaction.
      const created = await send("/auth/v1/admin/users", service, {
        email, password, email_confirm: true,
        app_metadata: { trackdoc_staff_provisioning: { actor_id: id, name: fullName, role } },
      }, service);
      if (created.ok) return result(201, { ok: true });
      if (created.status === 429) return result(429);
      if (created.status >= 500) return result(503);
      const failure = await created.json().catch(() => ({}));
      return result(created.status === 409 || ["email_exists", "user_already_exists"].includes(failure.error_code ?? failure.code) ? 409 : 400);
    }

    if (!name?.trim()) return result(400);

    const invited = await send("/auth/v1/invite?redirect_to=" + encodeURIComponent(site + "/?password=invite"), service, { email }, service);
    if (!invited.ok) return result(invited.status === 429 ? 429 : invited.status >= 500 ? 503 : 409);
    const { id: target } = await invited.json();
    if (!target) return result(503);
    const updated = await send("/rest/v1/rpc/trackdoc_write", token, {
      action: "member_add", document: null, data: { id: target, email, name: name.trim(), role },
    });
    if (!updated.ok) return result(503);
    return result(201, { ok: true });
  } catch {
    return result(503);
  }
});
