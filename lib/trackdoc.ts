export type Role = "cs" | "shipping" | "admin";
export type Status = "draft" | "pending" | "issue" | "received";
export type FileKind = "slip" | "envelope";
export type Profile = { user_id: string; full_name: string; email: string; role: Role; active: boolean };
export type DocumentInput = { customer: string; sent_from?: string; carrier: string; tracking: string; sent_on: string; expected_on: string; notes: string };
export type LineDelivery = {
  state: "unsent" | "pending" | "failed" | "sent";
  at?: string;
  reason?: "quota" | "expired" | "line";
};
export type DocumentRow = DocumentInput & {
  id: string; reference_no: string; sent_from: string; status: Status; created_at: string; updated_at: string;
  received_at: string | null; trashed_at: string | null; created_by: string;
  line_delivery?: LineDelivery;
};
export type DocumentFile = { kind: FileKind; bytes: number; mime_type: string };
export type DraftSummary = Pick<DocumentRow, "id" | "customer" | "reference_no">;
type StaffPermissions = Pick<Profile, "role" | "active">;
type MemberChange = {
  account: Pick<Profile, "user_id" | "full_name" | "email">;
  before: StaffPermissions;
  after: StaffPermissions;
};
export const documentFieldNames = {
  customer: "ชื่อลูกค้า", sent_from: "ส่งจาก", carrier: "บริษัทขนส่ง", tracking: "เลข Tracking", sent_on: "วันที่ส่ง", notes: "หมายเหตุ",
};
type DocumentChange = {
  reference_no: string;
  fields?: { field: keyof typeof documentFieldNames; before: string; after: string }[];
  evidence?: { kind: FileKind; replaced: boolean };
};
export type AuditEvent = {
  id: number; actor_name: string; action: string; created_at: string; reason: string | null; document_id: string | null;
  member_change?: MemberChange | null;
  document_change?: { details: DocumentChange } | null;
};
export type Detail = { document: DocumentRow; files: DocumentFile[]; events: AuditEvent[] };
export const managementFilters = ["all", "pending", "overdue", "issue", "received", "trash"] as const;
export type Filter = typeof managementFilters[number] | "queue" | "today" | "draft";
export type Counts = Record<"queue" | "today" | "overdue" | "issue" | "received", number>;
export const roles: Record<Role, string> = { cs: "CS", shipping: "Shipping แหลมฉบัง", admin: "ผู้ดูแลระบบ" };
export const minimumStaffPasswordLength = 12;
export const maximumStaffPasswordBytes = 72;
export function staffPasswordError(password: string) {
  if (password.length < minimumStaffPasswordLength) return "รหัสผ่านต้องมีอย่างน้อย " + minimumStaffPasswordLength + " ตัวอักษร";
  if (new TextEncoder().encode(password).length > maximumStaffPasswordBytes) return "รหัสผ่านยาวเกินไป กรุณาใช้รหัสผ่านที่สั้นลง";
}
export const kindNames: Record<FileKind, string> = { slip: "สลิปขนส่ง", envelope: "หน้าซอง" };
export const statusNames: Record<Status, string> = { draft: "ร่าง", pending: "รอรับ", issue: "มีปัญหา", received: "รับแล้ว" };
export const eventNames: Record<string, string> = {
  attach: "แนบหลักฐาน", publish: "ส่งเข้าคิวรับ", edit: "แก้ข้อมูลเอกสาร", received: "ยืนยันรับแล้ว",
  issue: "แจ้งปัญหา", pending: "ส่งกลับเข้าคิว", member_add: "เพิ่มผู้ใช้", member_update: "เปลี่ยนสิทธิ์ผู้ใช้",
  member_delete: "ลบบัญชีผู้ใช้", trash: "ย้ายเข้าถังขยะ", restore: "กู้คืนเอกสาร", replace_evidence: "แก้รูปหลักฐาน",
};
export const localDay = (date = new Date()) => new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Bangkok", year: "numeric", month: "2-digit", day: "2-digit",
}).format(date);
export const displayDay = (date: string, year = false) => new Intl.DateTimeFormat("th-TH", {
  timeZone: "Asia/Bangkok", day: "numeric", month: "short", year: year ? "numeric" : undefined,
}).format(new Date(date.length === 10 ? date + "T00:00:00+07:00" : date));
export const displayMoment = (date: string) => new Intl.DateTimeFormat("th-TH", {
  timeZone: "Asia/Bangkok", dateStyle: "medium", timeStyle: "short",
}).format(new Date(date));
export function overdueSentThrough(day: string) {
  const cutoff = new Date(day + "T00:00:00Z");
  cutoff.setUTCDate(cutoff.getUTCDate() - 2);
  return cutoff.toISOString().slice(0, 10);
}
export const overdue = (doc: Pick<DocumentRow, "status" | "sent_on"> & { trashed_at?: string | null }, day: string) =>
  !doc.trashed_at && doc.status === "pending" && doc.sent_on <= overdueSentThrough(day);
