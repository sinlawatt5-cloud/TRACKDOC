import { env } from "cloudflare:workers";
import { localDay, type LineDelivery } from "../trackdoc";
import { buildDigest, previousBangkokDay, type DigestEntry, type DigestPart } from "../line-digest";
import { evidencePreviewKey, makeEvidencePreview } from "./evidence-preview";

const config = env as Cloudflare.Env;
const groupPattern = /^C[0-9a-f]{32}$/;
const imageKey = /^evidence\/[a-f0-9-]{36}\/(slip|envelope)\/[a-f0-9-]{36}$/;
const pairObject = "line-digest/pairing";
const encoder = new TextEncoder();
const headers = { "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow" };
const response = (body: unknown, status = 200) => Response.json(body, { status, headers });
const hex = (value: Uint8Array) => Array.from(value, (b) => b.toString(16).padStart(2, "0")).join("");
const signatureBytes = (value: string) => Uint8Array.from(value.match(/../g) ?? [], (part) => parseInt(part, 16));

async function hmac(secret: string) {
  return crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

async function verifySecret(expected: string, provided: string) {
  if (!provided || provided.length > 128) return false;
  const key = await hmac(expected);
  const signed = await crypto.subtle.sign("HMAC", key, encoder.encode(expected));
  return crypto.subtle.verify("HMAC", key, signed, encoder.encode(provided));
}

async function signedPreview(origin: string, key: string | null, deadline: number, signer: CryptoKey, full = false) {
  if (!key || !imageKey.test(key)) return undefined;
  const sig = await crypto.subtle.sign("HMAC", signer, encoder.encode((full ? "line-original:" : "line-preview:") + key + ":" + deadline));
  const url = new URL("/api/track/line/preview", origin);
  url.search = new URLSearchParams({ key, until: String(deadline), sig: hex(new Uint8Array(sig)) }).toString();
  if (full) url.searchParams.set("full", "1");
  return url.href;
}

export async function linePreview(url: URL) {
  const key = url.searchParams.get("key") ?? "";
  const until = url.searchParams.get("until") ?? "";
  const sig = url.searchParams.get("sig") ?? "";
  const full = url.searchParams.get("full") === "1";
  const secret = config.TRACKDOC_LINE_DIGEST_SECRET;
  if (!secret || !config.BUCKET || !imageKey.test(key) || !/^\d{10}$/.test(until) ||
    Number(until) <= Date.now() / 1000 || !/^[a-f0-9]{64}$/.test(sig) ||
    !await crypto.subtle.verify("HMAC", await hmac(secret), signatureBytes(sig), encoder.encode((full ? "line-original:" : "line-preview:") + key + ":" + until))) {
    return new Response(null, { status: 404, headers });
  }
  try {
    if (full) {
      const original = await config.BUCKET.get(key);
      const mime = original?.httpMetadata?.contentType;
      if (!original || original.size > 10_000_000 || (mime !== "image/jpeg" && mime !== "image/png")) {
        return new Response(null, { status: 404, headers });
      }
      return new Response(original.body, { headers: { ...headers, "Content-Type": mime, "Content-Length": String(original.size) } });
    }
    const source = await config.BUCKET.get(evidencePreviewKey(key)) ?? await config.BUCKET.get(key);
    if (!source || source.size > 10 * 1024 * 1024) return new Response(null, { status: 404, headers });
    const jpeg = await makeEvidencePreview(new Uint8Array(await source.arrayBuffer()), "jpeg");
    if (!jpeg || jpeg.length > 1_000_000) return new Response(null, { status: 404, headers });
    return new Response(new Uint8Array(jpeg), { headers: { ...headers, "Content-Type": "image/jpeg" } });
  } catch {
    return new Response(null, { status: 404, headers });
  }
}

export async function lineWebhook(request: Request) {
  const secret = config.TRACKDOC_LINE_CHANNEL_SECRET;
  const signature = request.headers.get("x-line-signature");
  if (!secret || !signature || Number(request.headers.get("content-length")) > 262_144) return response({}, 403);
  let mac: Uint8Array<ArrayBuffer>;
  try { mac = Uint8Array.from(atob(signature), (c) => c.charCodeAt(0)); }
  catch { return response({}, 403); }
  const body = await request.arrayBuffer();
  if (body.byteLength > 262_144 || !await crypto.subtle.verify("HMAC", await hmac(secret), mac, body)) return response({}, 403);
  const pairCode = config.TRACKDOC_LINE_PAIR_CODE;
  if (!pairCode || !config.BUCKET) return response({ ok: true });
  let payload: { events?: Array<{ type?: string; source?: { type?: string; groupId?: string }; message?: { type?: string; text?: string } }> };
  try { payload = JSON.parse(new TextDecoder().decode(body)); }
  catch { return response({}, 400); }
  for (const event of payload.events ?? []) {
    const group = event.source?.groupId;
    if (event.type === "message" && event.source?.type === "group" && group && groupPattern.test(group) &&
      event.message?.type === "text" && event.message.text?.trim() === "trackdoc connect " + pairCode) {
      await config.BUCKET.put(pairObject, JSON.stringify({ group, pairedAt: new Date().toISOString() }));
    }
  }
  return response({ ok: true });
}

function options() {
  const mode = config.TRACKDOC_LINE_MODE === "live" ? "live" : config.TRACKDOC_LINE_MODE === "test" ? "test" : "off";
  const group = config.TRACKDOC_LINE_GROUP_ID;
  const configured = Boolean(group && groupPattern.test(group) && config.TRACKDOC_LINE_ACCESS_TOKEN);
  return { mode, group, configured };
}

export function lineDeliverySchedule() {
  const { mode, group, configured } = options();
  const start = config.TRACKDOC_LINE_START_DAY;
  return {
    group: group && groupPattern.test(group) ? group : null,
    start: mode === "live" && configured && config.TRACKDOC_LINE_DIGEST_SECRET && start && /^\d{4}-\d{2}-\d{2}$/.test(start) ? start : null,
  };
}

export type LineDeliveryRecord = {
  id: string;
  published_at: string;
  accepted_at: string | null;
  state: string | null;
  error_code: string | null;
};

export function lineDeliveryStatus(row: LineDeliveryRecord, start: string | null, now: Date): LineDelivery {
  if (row.accepted_at) return { state: "sent", at: row.accepted_at };
  const day = localDay(new Date(row.published_at));
  if (!start || day < start) return { state: "unsent" };
  const scheduled = new Date(new Date(day + "T08:00:00+07:00").getTime() + 86_400_000);
  if (row.state === "quota") return { state: "failed", reason: "quota" };
  if (row.state === "failed") return { state: "failed", reason: row.error_code === "retry_window_expired" ? "expired" : "line" };
  if (row.state === "sent" || row.state === "empty") return { state: "unsent" };
  if (now.getTime() >= scheduled.getTime() + 2 * 3_600_000) return { state: "failed", reason: "expired" };
  return { state: "pending", at: scheduled.toISOString() };
}

export async function lineSettings() {
  const { mode, configured } = options();
  const paired = await config.BUCKET?.get(pairObject);
  const startsOn = lineDeliverySchedule().start;
  return { mode, configured, startsOn, pair: paired ? await paired.json() : null };
}

function lineTransport(operation: "group" | "validate" | "push" | "quota" | "usage", group: string, part?: DigestPart) {
  if (!config.SUPABASE_URL || !config.SUPABASE_PUBLISHABLE_KEY ||
    !config.TRACKDOC_LINE_DIGEST_SECRET || !config.TRACKDOC_LINE_ACCESS_TOKEN) throw new Error("line_not_configured");
  return fetch(new URL("/functions/v1/line-digest", config.SUPABASE_URL), {
    method: "POST", redirect: "manual", signal: AbortSignal.timeout(20_000),
    headers: {
      apikey: config.SUPABASE_PUBLISHABLE_KEY, "Content-Type": "application/json",
      "x-trackdoc-digest-secret": config.TRACKDOC_LINE_DIGEST_SECRET,
      "x-trackdoc-line-token": config.TRACKDOC_LINE_ACCESS_TOKEN,
    },
    body: JSON.stringify({ operation, group, part }),
  });
}

export async function checkLineConnection() {
  const { group, configured } = options();
  if (!group || !configured) return { state: "unconfigured" as const };
  try {
    const result = await lineTransport("group", group);
    if (!result.ok) return {
      state: result.status === 401 || result.status === 403 || result.status === 404
        ? "inaccessible" as const : "unavailable" as const,
      checkedAt: new Date().toISOString(),
    };
    const { groupName } = await result.json<{ groupName?: string }>();
    if (typeof groupName !== "string" || !groupName.trim()) {
      return { state: "unavailable" as const, checkedAt: new Date().toISOString() };
    }
    return { state: "connected" as const, groupName, checkedAt: new Date().toISOString() };
  } catch {
    return { state: "unavailable" as const, checkedAt: new Date().toISOString() };
  }
}

async function callLine(group: string, part: DigestPart) {
  let result: Response;
  try {
    result = await lineTransport("push", group, part);
  } catch {
    return { state: "retry", errorCode: "network" } as const;
  }
  const requestId = result.headers.get("x-line-accepted-request-id") ?? result.headers.get("x-line-request-id");
  if (result.ok || (result.status === 409 && result.headers.has("x-line-accepted-request-id"))) {
    return { state: "accepted", requestId } as const;
  }
  if (result.status === 429) {
    const reason = await result.json<{ message?: string }>().catch(() => ({} as { message?: string }));
    if (/monthly|message\s*limit|quota/i.test(reason.message ?? "")) return { state: "quota", errorCode: "line_quota" } as const;
  }
  return { state: result.status >= 500 || result.status === 429 ? "retry" : "failed", errorCode: "line_" + result.status } as const;
}

function sampleDigest(origin: string): DigestPart {
  const fixture = (name: string) => new URL("/line-test/" + name + ".jpg", origin).href;
  return {
    key: crypto.randomUUID(),
    messages: [
      { type: "text", text: "🧪 ทดสอบ · Trackdoc\nเอกสารจำลอง 1 รายการ · TEST-01\nรูปแรก: สลิป · รูปที่สอง: หน้าซอง\nแตะรูปเพื่อเปิดดูแบบเต็มใน LINE" },
      { type: "image", originalContentUrl: fixture("slip-full"), previewImageUrl: fixture("slip") },
      { type: "image", originalContentUrl: fixture("envelope-full"), previewImageUrl: fixture("envelope") },
    ],
  };
}

export async function lineTest(request: Request) {
  const { mode, group, configured } = options();
  if (mode !== "test" || !group || !configured) return response({ error: "ตั้งโหมดทดสอบและกลุ่ม LINE ก่อนส่งตัวอย่าง" }, 409);
  const origin = new URL(request.url).origin;
  const day = previousBangkokDay(new Date());
  const part = sampleDigest(origin);
  // A repeated click or a lost response must not send the sample twice.
  const fingerprint = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode("trackdoc-line-image-test:" + group + ":" + day))));
  part.key = fingerprint.slice(0, 8) + "-" + fingerprint.slice(8, 12) + "-4" + fingerprint.slice(13, 16) + "-8" +
    fingerprint.slice(17, 20) + "-" + fingerprint.slice(20, 32);
  const result = await callLine(group, part);
  return result.state === "accepted" ? response({ ok: true, requestId: result.requestId }) :
    response({ error: result.state === "quota" ? "โควต้า LINE ไม่พอ" : "LINE ยังไม่รับตัวอย่าง (" + result.errorCode + ")" }, 502);
}

async function lineManuallySendDocument(request: Request, secret: string) {
  const { mode, group, configured } = options();
  const [approvedRef, expires] = (config.TRACKDOC_LINE_MANUAL_REFERENCE ?? "").split(":");
  const end = Number(expires);
  if (mode !== "test" || !group || !configured || !config.BUCKET ||
    !/^TD-[A-F0-9]{12}$/.test(approvedRef) || !Number.isSafeInteger(end) || end <= Date.now() / 1000) {
    return response({ state: "manual_test_disabled" }, 403);
  }
  const entry = await request.json<{ id?: string; reference?: string; slip?: string; envelope?: string }>().catch(() => null);
  if (!entry || entry.reference !== approvedRef || typeof entry.id !== "string" || !/^[a-f0-9-]{36}$/.test(entry.id) ||
    typeof entry.slip !== "string" || !imageKey.test(entry.slip) || !entry.slip.startsWith("evidence/" + entry.id + "/slip/") ||
    typeof entry.envelope !== "string" || !imageKey.test(entry.envelope) || !entry.envelope.startsWith("evidence/" + entry.id + "/envelope/")) {
    return response({ state: "unexpected_document" }, 400);
  }
  const originals = [entry.slip, entry.envelope];
  const found = await Promise.all(originals.map((key) => config.BUCKET!.head(key)));
  if (found.some((object) => !object || object.size > 1_000_000 ||
    !["image/jpeg", "image/png"].includes(object.httpMetadata?.contentType ?? ""))) {
    return response({ state: "photo_missing_or_unsupported" }, 409);
  }
  const signer = await hmac(secret);
  const origin = new URL(request.url).origin;
  const images = await Promise.all(originals.map(async (key) => {
    // These uploaded photos already fit the LINE preview limit, so use the protected original for both sizes.
    const url = (await signedPreview(origin, key, end + 2 * 86400, signer, true))!;
    return { type: "image" as const, originalContentUrl: url, previewImageUrl: url };
  }));
  const fingerprint = hex(new Uint8Array(await crypto.subtle.digest(
    "SHA-256", encoder.encode("trackdoc-approved-document:" + group + ":" + approvedRef + ":" + end),
  )));
  const key = fingerprint.slice(0, 8) + "-" + fingerprint.slice(8, 12) + "-4" + fingerprint.slice(13, 16) +
    "-8" + fingerprint.slice(17, 20) + "-" + fingerprint.slice(20, 32);
  const result = await callLine(group, { key, messages: [
    { type: "text", text: "🧪 Trackdoc · ทดสอบส่งเอกสารจากเว็บ\nเลขอ้างอิง " + approvedRef +
      "\nรูปแรก: สลิป · รูปที่สอง: หน้าซอง\nแตะรูปเพื่อเปิดดูแบบเต็มใน LINE" },
    ...images,
  ] });
  return result.state === "accepted" ? response({ ok: true, requestId: result.requestId }) :
    response({ state: result.state, error: result.errorCode }, 502);
}

type Claim = { state: string; entries: DigestEntry[] | null; parts: DigestPart[] | null; nextPart: number };

export async function runLineDigest(request: Request) {
  const secret = config.TRACKDOC_LINE_DIGEST_SECRET;
  if (!secret || !await verifySecret(secret, request.headers.get("x-trackdoc-digest-secret") ?? "")) return response({}, 403);
  const { mode, group, configured } = options();
  const action = new URL(request.url).searchParams;
  // The scheduler credential can send a fixture only in test mode; live runs still use the time window.
  if (action.get("sample") === "1") return lineTest(request);
  if (action.get("manual") === "1") return lineManuallySendDocument(request, secret);
  if (action.get("check") === "quota") {
    if (!group || !configured) return response({ state: "unconfigured" }, 409);
    try {
      const [limitResponse, usageResponse] = await Promise.all([lineTransport("quota", group), lineTransport("usage", group)]);
      if (!limitResponse.ok || !usageResponse.ok) return response({
        state: "line_quota_unavailable", limitStatus: limitResponse.status, usageStatus: usageResponse.status,
      }, 502);
      const quota = await limitResponse.json<{ type: string; value?: number }>();
      const { totalUsage } = await usageResponse.json<{ totalUsage: number }>();
      if (!Number.isSafeInteger(totalUsage) || totalUsage < 0 ||
        (quota.type !== "none" && (quota.type !== "limited" || !Number.isSafeInteger(quota.value) || quota.value! < 0))) {
        return response({ state: "unknown_quota" }, 502);
      }
      const limit = quota.type === "limited" ? quota.value! : null;
      return response({
        limit, used: totalUsage, remaining: limit === null ? null : Math.max(0, limit - totalUsage),
        checkedAt: new Date().toISOString(),
      });
    } catch {
      return response({ state: "line_unreachable" }, 502);
    }
  }
  if (action.get("check") === "1") {
    if (!group || !configured) return response({ state: "unconfigured" }, 409);
    const sample = sampleDigest(new URL(request.url).origin);
    try {
      const [groupResponse, payloadResponse] = await Promise.all([
        lineTransport("group", group), lineTransport("validate", group, sample),
      ]);
      const groupInfo = groupResponse.ok ? await groupResponse.json<{ groupName: string }>() : null;
      return response({ groupStatus: groupResponse.status, groupName: groupInfo?.groupName, payloadStatus: payloadResponse.status },
        groupResponse.ok && payloadResponse.ok ? 200 : 502);
    } catch {
      return response({ state: "line_unreachable" }, 502);
    }
  }
  const start = config.TRACKDOC_LINE_START_DAY;
  const now = new Date();
  const day = previousBangkokDay(now);
  if (mode !== "live" || !group || !configured || !start || !/^\d{4}-\d{2}-\d{2}$/.test(start) || day < start) {
    return response({ state: "disabled" });
  }
  if (!config.SUPABASE_URL || !config.SUPABASE_PUBLISHABLE_KEY) return response({ state: "db_unavailable" }, 503);
  const rpcUrl = new URL("/rest/v1/rpc/trackdoc_line_digest", config.SUPABASE_URL);
  const lease = crypto.randomUUID();
  async function rpc<T>(operation: string, data = {}) {
    const res = await fetch(rpcUrl, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(15_000),
      headers: { apikey: config.SUPABASE_PUBLISHABLE_KEY!, "x-trackdoc-digest-secret": secret!, "Content-Type": "application/json" },
      body: JSON.stringify({ operation, day, group_id: group, lock_id: lease, data }),
    });
    if (!res.ok) throw new Error("digest_rpc_" + res.status);
    return res.json<T>();
  }
  async function finish(state: string, errorCode?: string) {
    await rpc("finish", { state, errorCode });
    return response({ state }, state === "retry" ? 503 : 200);
  }
  try {
    const run = await rpc<Claim>("claim");
    if (run.state !== "claimed") return response({ state: run.state });
    let parts = run.parts;
    if (!parts) {
      const entries = run.entries ?? [];
      if (!entries.length) return await finish("empty");
      const signer = await hmac(secret);
      const deadline = Math.floor(now.getTime() / 1000) + 2 * 86400;
      const origin = new URL(request.url).origin;
      const urls = await Promise.all(entries.map(async (entry) => ({
        slip: await signedPreview(origin, entry.slip, deadline, signer),
        envelope: await signedPreview(origin, entry.envelope, deadline, signer),
      })));
      parts = buildDigest(day, entries, origin, urls);
      await rpc("prepare", { parts, total: entries.length });
    }
    // Checkpoint each API request so partial rounds resume at the first unsent part.
    for (const part of parts.slice(run.nextPart, run.nextPart + 4)) {
      const outcome = await callLine(group, part);
      if (outcome.state !== "accepted") return await finish(outcome.state, outcome.errorCode);
      await rpc("accepted", { requestId: outcome.requestId });
    }
    return await finish(parts.length <= run.nextPart + 4 ? "sent" : "retry");
  } catch (error) {
    console.error("Trackdoc LINE digest failed", day, error instanceof Error && /^digest_rpc_\d+$/.test(error.message) ? error.message : "connection");
    return response({ state: "retry" }, 503);
  }
}
