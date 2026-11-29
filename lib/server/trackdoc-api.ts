import { env as bindings } from "cloudflare:workers";
import { localDay, managementFilters, overdueSentThrough, staffPasswordError, type AuditEvent, type Counts, type DocumentFile, type DocumentInput, type DocumentRow, type DraftSummary, type Filter, type Profile } from "../trackdoc";
import { z } from "zod";
import { evidencePreviewKey, makeEvidencePreview } from "./evidence-preview";
import { checkLineConnection, lineDeliverySchedule, lineDeliveryStatus, linePreview, lineSettings, lineTest, lineWebhook, runLineDigest, type LineDeliveryRecord } from "./line-digest";

const env = bindings as Cloudflare.Env;
const ACCESS = "trackdoc_access";
const REFRESH = "trackdoc_refresh";
const MAX_FILE = 10 * 1024 * 1024;
const uuid = z.string().uuid();
const email = z.string().trim().email().max(254);
const password = z.string().min(1).max(256);
const newPassword = z.string().transform((value) => {
  const error = staffPasswordError(value);
  if (error) throw new Failure(400, error);
  return value;
});
const role = z.enum(["cs", "shipping", "admin"]);
const status = z.enum(["pending", "issue", "received"]);
const kind = z.enum(["slip", "envelope"]);
const reason = z.string().trim().max(500).optional();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((value) => {
  const parsed = new Date(value);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
});
const documentFields = z.object({
  customer: z.string().trim().min(1).max(160),
  carrier: z.string().trim().min(1).max(100),
  sent_from: z.string().trim().max(100).optional(),
  tracking: z.string().trim().max(100).default(""),
  sent_on: date,
  expected_on: date,
  notes: z.string().trim().max(1000).default(""),
});
const input = documentFields.refine((value) => value.expected_on >= value.sent_on);
const draftInput = documentFields.partial({ carrier: true, expected_on: true }).transform((value) => ({
  ...value,
  carrier: value.carrier ?? "—",
  expected_on: value.expected_on ?? value.sent_on,
})).pipe(input);
const member = z.object({ name: z.string().trim().min(1).max(120), email, role });
const newMember = member.extend({
  name: z.string().trim().max(120).optional(),
  password: newPassword,
});
const keys = ["queue", "today", "overdue", "issue", "received"] as const;
const documentColumns = "id,reference_no,customer,carrier,tracking,sent_from,sent_on,expected_on,notes,status,created_at,updated_at,created_by,received_at,trashed_at";
const auditColumns = "id,action,actor_name,reason,created_at,document_id";
const documentChange = ",document_change:document_audit_details(details)";
const failures: Record<string, string> = {
  permission_denied: "บัญชีนี้ไม่มีสิทธิ์ทำรายการ",
  not_found: "ไม่พบรายการที่ต้องการ",
  self_change: "ให้ผู้ดูแลคนอื่นเปลี่ยนสิทธิ์ของบัญชีนี้",
  self_delete: "ผู้ดูแลไม่สามารถลบบัญชีตนเองได้",
  reason_required: "กรอกเหตุผลก่อนบันทึก",
  files_required: "แนบรูปสลิปขนส่งก่อนส่งเข้าคิว",
};

type Session = { access_token: string; refresh_token: string; expires_in: number };
type Context = { token: string; profile: Profile; refresh?: Session };
type InternalFile = DocumentFile & { object_key: string };
class Failure extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

function baseHeaders() {
  return new Headers({
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
  });
}
function cookie(request: Request, key: string) {
  return request.headers.get("cookie")?.split(";").map((part) => part.trim())
    .find((part) => part.startsWith(key + "="))?.slice(key.length + 1) ?? "";
}
function setCookies(headers: Headers, session?: Session) {
  for (const [key, value, age] of [
    [ACCESS, session?.access_token, session?.expires_in ?? 0],
    [REFRESH, session?.refresh_token, session ? 7 * 86400 : 0],
  ] as const) {
    headers.append("Set-Cookie", key + "=" + (value ?? "") + "; Path=/; Max-Age=" + age + "; HttpOnly; Secure; SameSite=Lax");
  }
}
function json(value: unknown, code = 200, session?: Session, clear = false) {
  const headers = baseHeaders();
  if (session || clear) setCookies(headers, session);
  return Response.json(value, { status: code, headers });
}

function supabase(path: string, options: RequestInit = {}, token?: string, key?: string) {
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) throw new Failure(503, "ระบบยังตั้งค่าการเชื่อมต่อไม่ครบ");
  const headers = new Headers(options.headers);
  const apiKey = key ?? env.SUPABASE_PUBLISHABLE_KEY;
  headers.set("apikey", apiKey);
  if (token) headers.set("Authorization", "Bearer " + token);
  if (options.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  return fetch(new URL(path, env.SUPABASE_URL), { ...options, headers, redirect: "manual" }).catch((error) => {
    const raw = error instanceof Error ? error.message : "fetch_failed";
    const diagnosis = raw.replace(/https?:\/\/\S+|sb_(?:publishable|secret)_\S+|Bearer\s+\S+/gi, "[redacted]");
    console.error("Trackdoc Supabase connection", path.split("?")[0].split("/").slice(0, 4).join("/"), diagnosis.slice(0, 180));
    throw new Failure(503, "เชื่อมต่อ Supabase ไม่ได้ กรุณาลองอีกครั้ง");
  });
}
function authPost(path: string, body: unknown, token?: string) {
  return supabase("/auth/v1/" + path, { method: "POST", body: JSON.stringify(body) }, token);
}
async function requireProfile(token: string) {
  const userResponse = await supabase("/auth/v1/user", {}, token);
  if (userResponse.status === 401 || userResponse.status === 403) throw new Failure(401, "กรุณาเข้าสู่ระบบอีกครั้ง");
  if (!userResponse.ok) throw new Failure(503, "ตรวจบัญชีไม่ได้ กรุณาลองอีกครั้ง");
  const user = await userResponse.json() as { id: string };
  const own = await supabase("/rest/v1/staff_profiles?select=user_id,full_name,email,role,active&active=eq.true&user_id=eq." + encodeURIComponent(user.id), {}, token);
  if (!own.ok) throw new Failure(503, "ตรวจสิทธิ์บัญชีไม่ได้ กรุณาลองอีกครั้ง");
  const [profile] = await own.json() as Profile[];
  if (!profile) throw new Failure(403, "บัญชียังไม่ได้รับอนุญาต กรุณาติดต่อผู้ดูแล");
  return profile;
}
async function current(request: Request): Promise<Context> {
  let token = cookie(request, ACCESS);
  let session: Session | undefined;
  if (token) {
    try {
      return { token, profile: await requireProfile(token) };
    } catch (error) {
      if (!(error instanceof Failure) || error.status !== 401) throw error;
    }
  }
  const refresh = cookie(request, REFRESH);
  if (!refresh) throw new Failure(401, "กรุณาเข้าสู่ระบบ");
  const response = await authPost("token?grant_type=refresh_token", { refresh_token: refresh });
  if (!response.ok) throw new Failure(401, "กรุณาเข้าสู่ระบบอีกครั้ง");
  session = await response.json() as Session;
  token = session.access_token;
  return { token, profile: await requireProfile(token), refresh: session };
}
async function readRows<T>(token: string, table: string, search: URLSearchParams, count = false) {
  const response = await supabase("/rest/v1/" + table + "?" + search, {
    headers: count ? { Prefer: "count=exact" } : undefined,
  }, token);
  if (!response.ok) throw new Failure(503, "เปิดข้อมูลไม่ได้ กรุณาลองอีกครั้ง");
  const rows = await response.json() as T[];
  const total = Number(response.headers.get("content-range")?.split("/").at(-1));
  return { rows, total: Number.isFinite(total) ? total : rows.length };
}
async function invokeRpc<T>(token: string, name: string, data: Record<string, unknown>, proof = false) {
  const response = await supabase("/rest/v1/rpc/" + name, {
    method: "POST",
    body: JSON.stringify(data),
    headers: proof && env.TRACKDOC_FILE_PROOF ? { "x-trackdoc-file-proof": env.TRACKDOC_FILE_PROOF } : undefined,
  }, token);
  const result = await response.json() as { code?: string; message?: string };
  if (!response.ok) {
    const msg = result.message && failures[result.message];
    const code = result.code === "42501" ? 403 : result.code === "P0002" ? 404 : 400;
    throw new Failure(response.status >= 500 ? 503 : code, msg || "บันทึกไม่สำเร็จ กรุณาตรวจข้อมูลแล้วลองอีกครั้ง");
  }
  return result as T;
}
function write<T>(token: string, action: string, document: string | null, data: unknown, proof = false) {
  return invokeRpc<T>(token, "trackdoc_write", { action, document, data }, proof);
}
function queryFor(filter: Filter, day: string, args?: URLSearchParams) {
  const query = new URLSearchParams({ trashed_at: filter === "trash" ? "not.is.null" : "is.null" });
  if (filter === "all" || filter === "trash") query.set("status", "neq.draft");
  if (filter === "queue" || filter === "today") query.set("status", "in.(pending,issue)");
  if (filter === "overdue") {
    query.set("status", "eq.pending");
    query.append("sent_on", "lte." + overdueSentThrough(day));
  }
  if (filter === "pending" || filter === "issue" || filter === "received" || filter === "draft") query.set("status", "eq." + filter);
  if (filter === "today") query.append("sent_on", "eq." + day);
  if (args?.get("from")) query.append("sent_on", "gte." + date.parse(args.get("from")));
  if (args?.get("to")) query.append("sent_on", "lte." + date.parse(args.get("to")));
  const needle = args?.get("q")?.trim().slice(0, 100);
  if (needle) {
    const escaped = needle.replace(/[\\"]/g, "\\$&").replace(/[%*]/g, "");
    query.set("or", "(" + ["customer", "reference_no", "sent_from", "tracking", "carrier"].map((key) => key + '.ilike."*' + escaped + '*"').join(",") + ")");
  }
  return query;
}
async function addLineDelivery(token: string, rows: DocumentRow[]) {
  const ids = rows.filter((row) => row.status !== "draft" && !row.trashed_at).map((row) => row.id);
  if (!ids.length) return rows;
  const { group, start } = lineDeliverySchedule();
  try {
    const records = await invokeRpc<LineDeliveryRecord[]>(token, "trackdoc_line_document_status", { ids, group_id: group });
    const now = new Date();
    const byId = new Map(records.map((row) => [row.id, lineDeliveryStatus(row, start, now)]));
    return rows.map((row) => {
      const delivery = byId.get(row.id);
      return delivery ? { ...row, line_delivery: delivery } : row;
    });
  } catch {
    console.error("Trackdoc could not read document LINE status");
    return rows;
  }
}

async function listDocuments(token: string, params: URLSearchParams, managed = false) {
  const filter = managed ? z.enum(managementFilters).catch("all").parse(params.get("filter")) :
    z.enum(["queue","today","overdue","issue","received","all","draft"]).catch("queue").parse(params.get("filter"));
  const page = z.coerce.number().int().min(1).max(10000).catch(1).parse(params.get("page") ?? "1");
  const day = localDay();
  const query = queryFor(filter, day, params);
  query.set("select", documentColumns);
  query.set("order", filter === "trash" ? "trashed_at.desc,id.asc" :
    filter === "all" || filter === "received" || filter === "draft" ? "updated_at.desc,id.asc" : "sent_on.asc,created_at.asc,id.asc");
  query.set("limit", "20");
  query.set("offset", String((page - 1) * 20));
  const listing = readRows<DocumentRow>(token, "documents", query, true).then(async (result) => ({
    ...result, rows: await addLineDelivery(token, result.rows),
  }));
  if (params.get("counts") !== "1") return { ...await listing, counts: {} };
  const [result, counts] = await Promise.all([listing, countDocuments(token, day)]);
  return { ...result, counts };
}
async function countDocuments(token: string, day = localDay()) {
  const counts = await Promise.all(keys.map(async (key) => {
    const filter = queryFor(key, day);
    filter.set("select", "id");
    filter.set("limit", "1");
    const { total } = await readRows<{ id: string }>(token, "documents", filter, true);
    return [key, total] as const;
  }));
  return Object.fromEntries(counts) as Counts;
}
async function findDocument(token: string, id: string, managed = false) {
  const query = new URLSearchParams({ id: "eq." + id, select: documentColumns });
  if (managed) query.set("status", "neq.draft");
  else query.set("trashed_at", "is.null");
  const { rows: [document] } = await readRows<DocumentRow>(token, "documents", query);
  if (!document) throw new Failure(404, "ไม่พบรายการที่ต้องการ");
  return document;
}
async function details(token: string, id: string, managed = false) {
  const document = await findDocument(token, id, managed);
  const [files, events, [withDelivery]] = await Promise.all([
    readRows<DocumentFile>(token, "document_files", new URLSearchParams({ document_id: "eq." + id, select: "kind,bytes,mime_type" })),
    readRows<AuditEvent>(token, "audit_events", new URLSearchParams({ document_id: "eq." + id, select: auditColumns + (managed ? documentChange : ""), order: "created_at.desc,id.desc", limit: "100" })),
    addLineDelivery(token, [document]),
  ]);
  return { document: withDelivery, files: files.rows, events: events.rows };
}
function knownImage(bytes: Uint8Array) {
  if (bytes.length < 20) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9) return "image/jpeg";
  if ([137,80,78,71,13,10,26,10].every((value, index) => bytes[index] === value) &&
    bytes[12] === 73 && bytes[13] === 72 && bytes[14] === 68 && bytes[15] === 82) return "image/png";
  const decoder = new TextDecoder();
  if (decoder.decode(bytes.subarray(0, 4)) === "RIFF" && decoder.decode(bytes.subarray(8, 12)) === "WEBP") return "image/webp";
  return null;
}
async function readImage(request: Request) {
  if (Number(request.headers.get("content-length")) > MAX_FILE || !request.body) {
    throw new Failure(413, "รูปต้องมีขนาดไม่เกิน 10 MB");
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_FILE) {
      await reader.cancel();
      throw new Failure(413, "รูปต้องมีขนาดไม่เกิน 10 MB");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const mime = knownImage(bytes);
  if (!mime) throw new Failure(415, "เลือกไฟล์รูป JPG, PNG หรือ WebP ที่เปิดอ่านได้");
  return { bytes, mime };
}
async function storedEvidencePreview(bucket: R2Bucket, objectKey: string) {
  const key = evidencePreviewKey(objectKey);
  const cached = await bucket.get(key);
  if (cached) return { body: cached.body, size: cached.size };

  const original = await bucket.get(objectKey);
  if (!original || original.size > MAX_FILE) return;
  let preview: Uint8Array | undefined;
  try { preview = await makeEvidencePreview(new Uint8Array(await original.arrayBuffer())); }
  catch { return; }
  if (!preview) return;
  // An upload may replace the original during thumbnail generation.
  await bucket.put(key, preview, { httpMetadata: { contentType: "image/webp" } }).then(async () => {
    if (!await bucket.head(objectKey)) await bucket.delete(key);
  }).catch(() => {});
  return { body: new Uint8Array(preview), size: preview.length };
}
async function evidence(request: Request, context: Context, id: string, fileKind: string, managed = false) {
  if (!env.BUCKET || !env.TRACKDOC_FILE_PROOF) throw new Failure(503, "พื้นที่เก็บรูปยังไม่พร้อม");
  const document = await findDocument(context.token, id, managed);
  if (request.method === "GET") {
    const { rows: [file] } = await readRows<InternalFile>(context.token, "document_files", new URLSearchParams({
      document_id: "eq." + id, kind: "eq." + fileKind, select: "object_key,kind,mime_type,bytes",
    }));
    if (!file) throw new Failure(404, "ไม่พบรูปหลักฐาน");
    const preview = new URL(request.url).searchParams.get("preview") === "1";
    if (preview) {
      const thumbnail = await storedEvidencePreview(env.BUCKET, file.object_key);
      if (!thumbnail) throw new Failure(404, "เปิดรูปย่อไม่ได้");
      const headers = baseHeaders();
      headers.set("Content-Type", "image/webp");
      headers.set("Content-Length", String(thumbnail.size));
      if (context.refresh) setCookies(headers, context.refresh);
      return new Response(thumbnail.body, { headers });
    }
    const object = await env.BUCKET.get(file.object_key);
    if (!object) throw new Failure(404, "ไม่พบรูปหลักฐาน");
    const headers = baseHeaders();
    headers.set("Content-Type", file.mime_type);
    headers.set("Content-Length", String(object.size));
    headers.set("Content-Disposition", "inline");
    if (context.refresh) setCookies(headers, context.refresh);
    return new Response(object.body, { headers });
  }
  if (managed ? context.profile.role !== "admin" || document.trashed_at :
    !(["cs", "admin"].includes(context.profile.role) && document.status === "draft")) {
    throw new Failure(403, "บัญชีนี้ไม่มีสิทธิ์แนบรูป");
  }
  let explanation: string | undefined;
  if (managed) {
    const encoded = request.headers.get("x-trackdoc-change-reason");
    try { explanation = encoded ? decodeURIComponent(encoded).trim() : undefined; }
    catch { throw new Failure(400, "ตรวจเหตุผลแล้วลองอีกครั้ง"); }
    reason.parse(explanation);
    if (document.status === "received" && !explanation) throw new Failure(400, failures.reason_required);
  }
  const { bytes, mime } = await readImage(request);
  const objectKey = "evidence/" + id + "/" + fileKind + "/" + crypto.randomUUID();
  await env.BUCKET.put(objectKey, bytes, { httpMetadata: { contentType: mime } });
  let saved: { old_key?: string };
  try {
    saved = await write(context.token, managed ? "replace_evidence" : "attach", id, {
      kind: fileKind, object_key: objectKey, mime_type: mime, bytes: bytes.length, reason: explanation,
    }, true);
  } catch (error) {
    // A gateway timeout can occur after the database committed. Preserve the object unless a definitive rejection was returned.
    if (error instanceof Failure && error.status < 500) await env.BUCKET.delete(objectKey).catch(() => {});
    throw error;
  }
  if (saved.old_key && saved.old_key !== objectKey) {
    await env.BUCKET.delete([saved.old_key, evidencePreviewKey(saved.old_key)]).catch(() => {});
  }
  return json({ ok: true }, 200, context.refresh);
}

async function body(request: Request) {
  if (Number(request.headers.get("content-length")) > 64000) throw new Failure(413, "ข้อมูลที่ส่งมีขนาดใหญ่เกินไป");
  const text = await request.text();
  if (text.length > 16000) throw new Failure(413, "ข้อมูลที่ส่งมีขนาดใหญ่เกินไป");
  try { return JSON.parse(text) as unknown; }
  catch { throw new Failure(400, "กรอกข้อมูลให้ครบแล้วลองอีกครั้ง"); }
}
async function editDocument(request: Request, token: string, id: string) {
  const values = await body(request);
  const explanation = z.object({ reason }).parse(values).reason;
  const payload: DocumentInput = input.parse(values);
  return write<DocumentRow>(token, "edit", id, { ...payload, reason: explanation });
}
async function manageNewStaff(context: Context, staff: z.infer<typeof member> | z.infer<typeof newMember>) {
  const create = "password" in staff;
  const response = await supabase("/functions/v1/staff-invite", {
    method: "POST", body: JSON.stringify({ ...staff, mode: create ? "create" : "invite" }),
  }, context.token);
  if (!response.ok) {
    if (response.status === 403) throw new Failure(403, "บัญชีนี้ไม่มีสิทธิ์เพิ่มพนักงาน");
    if (create && response.status === 409) throw new Failure(409, "อีเมลนี้มีบัญชีอยู่แล้ว กรุณาใช้อีเมลอื่น");
    if (create && response.status === 400) throw new Failure(400, "สร้างบัญชีไม่ได้ กรุณาตรวจอีเมลและรหัสผ่าน");
    if (response.status === 429) throw new Failure(429, "ทำรายการบ่อยเกินไป กรุณารอสักครู่แล้วลองใหม่");
    const code = response.status >= 500 ? 503 : 400;
    throw new Failure(code, create ? "สร้างบัญชีไม่ได้ กรุณาลองอีกครั้ง" : "ส่งคำเชิญไม่ได้ ตรวจอีเมลและการตั้งค่าระบบส่งอีเมลแล้วลองอีกครั้ง");
  }
  return json({ ok: true }, 201, context.refresh);
}
export async function handle(request: Request) {
  const url = new URL(request.url);
  const [, part, id, mode, fileKind, managedFileKind] = url.pathname.replace(/^\/api\/track/, "").split("/");
  const method = request.method;
  try {
    if (part === "line" && !mode) {
      if (id === "webhook" && method === "POST") return await lineWebhook(request);
      if (id === "digest" && method === "POST") return await runLineDigest(request);
      if (id === "preview" && method === "GET") return await linePreview(url);
    }
    if (method !== "GET" && request.headers.get("origin") !== url.origin) throw new Failure(403, "เปิดหน้าเว็บนี้แล้วลองใหม่อีกครั้ง");
    if (part === "login" && method === "POST") {
      const credentials = z.object({ email, password }).parse(await body(request));
      const response = await authPost("token?grant_type=password", credentials);
      if (!response.ok) {
        if (response.status === 429) throw new Failure(429, "ลองหลายครั้งเกินไป กรุณารอสักครู่");
        if (response.status >= 500) throw new Failure(503, "ระบบเข้าสู่ระบบขัดข้อง กรุณาลองอีกครั้ง");
        throw new Failure(401, "อีเมลหรือรหัสผ่านไม่ถูกต้อง");
      }
      const session = await response.json() as Session;
      return json(await requireProfile(session.access_token), 200, session);
    }
    if (part === "logout" && method === "POST") {
      const token = cookie(request, ACCESS);
      if (token) await authPost("logout?scope=local", {}, token).catch(() => {});
      return json({ ok: true }, 200, undefined, true);
    }
    if (part === "recover" && method === "POST") {
      const input = z.object({ email }).parse(await body(request));
      const response = await authPost("recover?redirect_to=" + encodeURIComponent(url.origin + "/?password=reset"), input);
      if (response.status >= 500) throw new Failure(503, "ส่งอีเมลไม่ได้ กรุณาลองภายหลัง");
      return json({ ok: true });
    }
    if (part === "password" && method === "POST") {
      const values = z.object({ accessToken: z.string().min(1).max(5000), refreshToken: z.string().min(1).max(1000), password: newPassword }).parse(await body(request));
      await requireProfile(values.accessToken);
      const response = await supabase("/auth/v1/user", { method: "PUT", body: JSON.stringify({ password: values.password }) }, values.accessToken);
      if (!response.ok) throw new Failure(400, "ตั้งรหัสผ่านไม่ได้ ลองตั้งรหัสผ่านอื่นหรือขอลิงก์ใหม่");
      const session = await authPost("token?grant_type=refresh_token", { refresh_token: values.refreshToken });
      if (!session.ok) return json({ ok: true });
      return json({ ok: true }, 200, await session.json() as Session);
    }

    const context = await current(request);
    const { token, profile, refresh } = context;
    if (part === "admin" && id === "line" && !fileKind) {
      if (profile.role !== "admin") throw new Failure(403, "บัญชีนี้ไม่มีสิทธิ์เข้าหน้าผู้ดูแล");
      if (!mode && method === "GET") {
        const [settings, runs] = await Promise.all([lineSettings(), invokeRpc(token, "trackdoc_line_digest_history", {})]);
        return json({ ...settings, runs }, 200, refresh);
      }
      if (mode === "connection" && method === "GET") {
        return json(await checkLineConnection(), 200, refresh);
      }
      if (mode === "test" && method === "POST") {
        const result = await lineTest(request);
        return json(await result.json(), result.status, refresh);
      }
    }
    if (part === "session" && method === "GET") return json(profile, 200, refresh);
    if (part === "account" && id === "password" && method === "POST") {
      const values = z.object({ current: password, next: newPassword }).parse(await body(request));
      if (values.current === values.next) throw new Failure(400, "ตั้งรหัสผ่านใหม่ให้ต่างจากรหัสผ่านเดิม");
      const proof = await authPost("token?grant_type=password", { email: profile.email, password: values.current });
      if (!proof.ok) {
        if (proof.status === 429) throw new Failure(429, "ลองหลายครั้งเกินไป กรุณารอสักครู่");
        if (proof.status >= 500) throw new Failure(503, "ระบบตรวจรหัสผ่านขัดข้อง กรุณาลองอีกครั้ง");
        throw new Failure(400, "รหัสผ่านปัจจุบันไม่ถูกต้อง");
      }
      const session = await proof.json() as Session;
      const updated = await supabase("/auth/v1/user", { method: "PUT", body: JSON.stringify({ password: values.next }) }, session.access_token);
      if (!updated.ok) {
        await authPost("logout?scope=local", {}, session.access_token).catch(() => {});
        throw new Failure(400, "เปลี่ยนรหัสผ่านไม่ได้ ลองใช้รหัสผ่านใหม่ที่รัดกุมขึ้น");
      }
      await authPost("logout?scope=global", {}, session.access_token).catch(() => {});
      return json({ ok: true }, 200, undefined, true);
    }
    if (part === "documents" && method === "GET" && !id) return json(await listDocuments(token, url.searchParams), 200, refresh);
    if (part === "documents" && id === "counts" && !mode && method === "GET") return json(await countDocuments(token), 200, refresh);
    if (part === "documents" && id === "latest-draft" && !mode && method === "GET") {
      if (profile.role === "shipping") throw new Failure(403, "บัญชีนี้ไม่มีสิทธิ์เปิดร่างเอกสาร");
      const { rows: [draft] } = await readRows<DraftSummary>(token, "documents", new URLSearchParams({
        select: "id,customer,reference_no", status: "eq.draft", trashed_at: "is.null", created_by: "eq." + profile.user_id,
        order: "updated_at.desc,id.asc", limit: "1",
      }));
      return json(draft ?? null, 200, refresh);
    }
    if (part === "documents" && id) {
      uuid.parse(id);
      if (mode === "files" && fileKind && (method === "GET" || method === "PUT")) return await evidence(request, context, id, kind.parse(fileKind));
      if (method === "GET" && !mode) return json(await details(token, id), 200, refresh);
      if (method === "POST" && mode === "draft") return json(await write<DocumentRow>(token, "draft", id, draftInput.parse(await body(request))), 200, refresh);
      if (method === "POST" && mode === "publish") return json(await write<DocumentRow>(token, "publish", id, {}), 200, refresh);
      if (method === "PATCH" && mode === "edit") return json(await editDocument(request, token, id), 200, refresh);
      if (method === "POST" && mode === "status") {
        const payload = z.object({ status, reason }).parse(await body(request));
        return json(await write<DocumentRow>(token, "status", id, payload), 200, refresh);
      }
    }

    if (part === "admin") {
      if (profile.role !== "admin") throw new Failure(403, "บัญชีนี้ไม่มีสิทธิ์เข้าหน้าผู้ดูแล");
      if (id === "documents") {
        if (method === "GET" && !mode) return json(await listDocuments(token, url.searchParams, true), 200, refresh);
        if (mode) {
          const documentId = uuid.parse(mode);
          if (method === "GET" && !fileKind) return json(await details(token, documentId, true), 200, refresh);
          if (fileKind === "files" && managedFileKind && (method === "GET" || method === "PUT")) {
            return await evidence(request, context, documentId, kind.parse(managedFileKind), true);
          }
          if (method === "PATCH" && fileKind === "edit") return json(await editDocument(request, token, documentId), 200, refresh);
          if (method === "POST" && (fileKind === "trash" || fileKind === "restore")) {
            const data = z.object({ reason }).parse(await body(request));
            return json(await write<DocumentRow>(token, fileKind, documentId, data), 200, refresh);
          }
        }
      }
      if (method === "GET" && id === "members") {
        const { rows } = await readRows<Profile>(token, "staff_profiles", new URLSearchParams({
          select: "user_id,full_name,email,role,active", order: "full_name.asc",
        }));
        return json({ rows, inviteEnabled: true }, 200, refresh);
      }
      if (method === "POST" && id === "members" && mode === "create") return await manageNewStaff(context, newMember.parse(await body(request)));
      if (method === "POST" && id === "members" && !mode) return await manageNewStaff(context, member.parse(await body(request)));
      if (method === "PATCH" && id === "members" && mode) {
        const values = z.object({ role, active: z.boolean(), reason: z.string().trim().min(1).max(500) }).parse(await body(request));
        return json(await write(token, "member_update", null, { ...values, id: uuid.parse(mode) }), 200, refresh);
      }
      if (method === "DELETE" && id === "members" && mode && !fileKind) {
        const target = uuid.parse(mode);
        return json(await invokeRpc(token, "trackdoc_remove_staff", { target_user_id: target }), 200, refresh);
      }
      if (method === "GET" && id === "audit") {
        const offset = z.coerce.number().int().min(0).max(100000).catch(0).parse(url.searchParams.get("offset"));
        return json(await readRows<AuditEvent>(token, "audit_events", new URLSearchParams({
          select: auditColumns + ",member_change" + documentChange, order: "created_at.desc,id.desc",
          limit: "30", offset: String(offset),
        }), true), 200, refresh);
      }
    }
    throw new Failure(404, "ไม่พบรายการที่ต้องการ");
  } catch (error) {
    if (error instanceof Failure) return json({ error: error.message }, error.status, undefined, error.status === 401 || error.status === 403 && part === "session");
    if (error instanceof z.ZodError) return json({ error: "ตรวจข้อมูลที่กรอกแล้วลองอีกครั้ง" }, 400);
    console.error("Trackdoc request failed", error instanceof Error ? error.name : "UnknownError");
    return json({ error: "ระบบขัดข้องชั่วคราว กรุณาลองอีกครั้ง" }, 503);
  }
}
