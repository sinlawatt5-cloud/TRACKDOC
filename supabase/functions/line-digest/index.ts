// Only the Trackdoc Sites server can call this transport.
Deno.serve(async (request) => {
  const reply = (value: unknown, status: number, extra = {}) => Response.json(value, {
    status, headers: { "Cache-Control": "no-store", ...extra },
  });
  const proof = request.headers.get("x-trackdoc-digest-secret") ?? "";
  if (request.method !== "POST" || !/^[0-9a-f]{64}$/.test(proof)) return reply({}, 403);

  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const origin = Deno.env.get("SUPABASE_URL");
  if (!key || !origin) return reply({}, 503);
  try {
    const auth = await fetch(origin + "/rest/v1/rpc/trackdoc_line_transport_authorized", {
      method: "POST", headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ proof }), signal: AbortSignal.timeout(5000),
    });
    if (!auth.ok || await auth.json() !== true) return reply({}, 403);

    const body = await request.json();
    const { operation, group, part } = body ?? {};
    const token = request.headers.get("x-trackdoc-line-token") ?? "";
    if (!/^C[0-9a-f]{32}$/.test(group) || !token || token.length > 2048) return reply({}, 400);
    const headers = new Headers({ Authorization: "Bearer " + token, "Content-Type": "application/json" });
    let path: string;
    let options: RequestInit;
    if (operation === "group") {
      path = "/v2/bot/group/" + group + "/summary";
      options = { method: "GET" };
    } else if (operation === "quota" || operation === "usage") {
      path = operation === "quota" ? "/v2/bot/message/quota" : "/v2/bot/message/quota/consumption";
      options = { method: "GET" };
    } else {
      if (!Array.isArray(part?.messages) || !part.messages.length || part.messages.length > 5) return reply({}, 400);
      if (operation === "push" && /^[a-f0-9-]{36}$/.test(part.key)) {
        headers.set("X-Line-Retry-Key", part.key);
        path = "/v2/bot/message/push";
        options = { method: "POST", body: JSON.stringify({ to: group, messages: part.messages }) };
      } else if (operation === "validate") {
        path = "/v2/bot/message/validate/push";
        options = { method: "POST", body: JSON.stringify({ messages: part.messages }) };
      } else return reply({}, 400);
    }

    const result = await fetch("https://api.line.me" + path, {
      ...options, headers, signal: AbortSignal.timeout(12_000), redirect: "error",
    });
    const forward: Record<string, string> = {};
    for (const name of ["x-line-request-id", "x-line-accepted-request-id"]) {
      const value = result.headers.get(name);
      if (value) forward[name] = value;
    }
    const value = await result.json().catch(() => ({}));
    const response = !result.ok ? { message: value.message }
      : operation === "group" ? { groupName: value.groupName }
        : operation === "quota" ? { type: value.type, value: value.value }
          : operation === "usage" ? { totalUsage: value.totalUsage } : {};
    // Preserve LINE codes separately from the gateway's ranges and authorization errors.
    return reply(response, result.status, forward);
  } catch {
    return reply({ message: "transport_unavailable" }, 503);
  }
});
