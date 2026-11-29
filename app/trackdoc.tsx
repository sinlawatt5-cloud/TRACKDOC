"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import {
  Archive, ArrowDownToLine, CalendarDays, Check, CircleAlert, ClipboardList, Clock3, Copy, FileText, Inbox, Layers3,
  CircleUserRound, Info, KeyRound, LogOut, Maximize2, MessageCircleMore, Package, Plus, RotateCcw, RotateCw, Search, Send, ShieldCheck, Upload, Users, X, ZoomIn, ZoomOut,
  ChevronDown, ChevronLeft, ChevronRight, Eye, EyeOff, Filter as FilterIcon, FolderCog, Trash2,
} from "lucide-react";
import {
  displayDay, displayMoment, documentFieldNames, eventNames, kindNames, localDay, managementFilters, maximumStaffPasswordBytes, minimumStaffPasswordLength, overdue, roles, staffPasswordError, statusNames,
  type AuditEvent, type Counts, type Detail, type DocumentInput, type DocumentRow, type DraftSummary, type FileKind, type Filter, type LineDelivery, type Profile, type Role,
} from "../lib/trackdoc";
import { Logo } from "./logo";
import { DocumentChoiceField } from "./document-choice-field";

type View = "queue" | "new" | "history" | "manage" | "admin";
type Listing = { rows: DocumentRow[]; total: number };
type ListingRequest = { view: View; revision: number; day: string; params: URLSearchParams };
type ListingResult = { request: ListingRequest; data?: Listing; error?: string };
type Recovery = { accessToken: string; refreshToken: string };
type Flash = { tone: "success" | "error"; message: string } | { tone: "dispatch"; reference: string };
const evidenceKinds = ["slip", "envelope"] as const;
const slipRequired = "แนบรูปสลิปขนส่งก่อนส่งเข้าคิว";
const evidenceAccept = "image/jpeg,image/png,image/webp";
const views = { queue: "คิวรับเอกสาร", new: "ส่งเอกสาร", history: "ประวัติเอกสาร", manage: "จัดการเอกสาร", admin: "ผู้ใช้และสิทธิ์" };
const queueTabs: { key: keyof Counts; title: string; tone?: string }[] = [
  { key: "queue", title: "คิวที่ยังเปิด", tone: "pending" }, { key: "today", title: "ส่งวันนี้" }, { key: "overdue", title: "ค้างข้ามวัน", tone: "late" },
  { key: "issue", title: "มีปัญหา", tone: "issue" }, { key: "received", title: "รับแล้ว", tone: "received" },
];
const managementTabNames = { all: "ทั้งหมด", pending: "รอรับ", overdue: "ค้างข้ามวัน", issue: "มีปัญหา", received: "รับแล้ว", trash: "ถังขยะ" };
const roleDescriptions: Record<Role, string> = {
  cs: "ส่งเอกสารและแก้ข้อมูลก่อนรับ",
  shipping: "ตรวจหลักฐาน ยืนยันรับ และแจ้งปัญหา",
  admin: "จัดการเอกสาร บัญชี และสิทธิ์พนักงาน",
};
const newInput = (): DocumentInput => ({ customer: "", carrier: "", tracking: "", sent_from: "", sent_on: localDay(), expected_on: localDay(), notes: "" });
const documentPath = (id: string, managed = false) => (managed ? "admin/documents/" : "documents/") + id;
const filePath = (id: string, kind: FileKind, managed = false) => "/api/track/" + documentPath(id, managed) + "/files/" + kind;
const validEvidence = (file: File) => file.size > 0 && file.size <= 10 * 1024 * 1024 && evidenceAccept.split(",").includes(file.type);
const errorText = (error: unknown) => error instanceof Error ? error.message : "เกิดข้อผิดพลาด กรุณาลองอีกครั้ง";
class RequestError extends Error { constructor(public status: number, message: string) { super(message); } }
async function api<T>(path: string, options: RequestInit = {}) {
  let response: Response;
  try {
    response = await fetch("/api/track/" + path, { cache: "no-store", ...options });
  } catch {
    throw new RequestError(0, "เชื่อมต่อไม่ได้ ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง");
  }
  const result: unknown = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = (result as { error?: string } | null)?.error;
    throw new RequestError(response.status, message || "ดำเนินการไม่สำเร็จ กรุณาลองอีกครั้ง");
  }
  return result as T;
}
function send<T>(url: string, body: unknown, method = "POST") {
  return api<T>(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
type NoticeTone = "error" | "success" | "info";
function Notice({ children, tone = "error", stamp = false }: { children: ReactNode; tone?: NoticeTone; stamp?: boolean }) {
  const Icon = tone === "success" ? Check : tone === "info" ? Info : CircleAlert;
  return <div className={"notice notice-" + tone} role={tone === "error" ? "alert" : "status"}>
    {stamp ? <span className="notice-stamp" aria-hidden><Icon size={16} /></span> : <Icon size={17} aria-hidden />}
    <span>{children}</span>
  </div>;
}
function DispatchReceipt({ reference }: { reference: string }) {
  const referenceText = useRef<HTMLElement>(null);
  const [copyFeedback, setCopyFeedback] = useState("");
  async function copyReference() {
    try {
      await navigator.clipboard.writeText(reference);
      setCopyFeedback("คัดลอกเลขอ้างอิงแล้ว");
    } catch {
      const text = referenceText.current;
      const selection = window.getSelection();
      if (text && selection) {
        const range = document.createRange();
        range.selectNodeContents(text);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      setCopyFeedback("คัดลอกอัตโนมัติไม่ได้ เลือกเลขอ้างอิงแล้วคัดลอกได้เลย");
    }
  }
  return <div className="dispatch-receipt">
    <Notice tone="success" stamp><strong className="receipt-title">ส่งเอกสารเข้าคิวแล้ว</strong>
      <span className="tracking receipt-reference" ref={referenceText}>{reference}</span></Notice>
    <div className="receipt-actions">
      <button type="button" className="button minimal compact" onClick={copyReference}><Copy size={16} aria-hidden />คัดลอกเลขอ้างอิง</button>
      <span className="receipt-feedback" role="status">{copyFeedback}</span>
    </div>
  </div>;
}
const deliveryBranches = [
  "M 26 47 H 174 C 238 47 235 86 300 86",
  "M 26 125 H 174 C 238 125 235 86 300 86",
] as const;
const deliverySharedPath = "H 485";
const deliveryCycle = "14s";

function RouteDocument() {
  return <>
    <path d="M-28 -7h10" className="delivery-route-dash" />
    <path d="M-13 8V-21Q-13 -23 -11 -23H7l9 9V8Q16 10 14 10h-25q-2 0 -2 -2Z" className="delivery-route-paper" />
    <path d="M7 -23v8q0 1 1 1h8Z" className="delivery-route-fold" />
    <path d="M-7 -11h10m-10 6h16m-16 6h13" className="delivery-route-paper-lines" />
  </>;
}

function LoginDeliveryRoute({ hovered = false }: { hovered?: boolean }) {
  const graphic = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const svg = graphic.current;
    if (!svg || typeof svg.pauseAnimations !== "function") return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const syncMotion = () => {
      if (hovered || reduce.matches) svg.pauseAnimations();
      else svg.unpauseAnimations();
    };
    syncMotion();
    reduce.addEventListener("change", syncMotion);
    return () => reduce.removeEventListener("change", syncMotion);
  }, [hovered]);
  return <div className="login-delivery-route">
    <svg ref={graphic} className="delivery-route-graphic" viewBox="0 0 552 148" role="img"
      aria-label="เส้นทางรับส่งเอกสารจากเอกมัยและสุวรรณภูมิไปแหลมฉบัง">
      <g className="delivery-route-track">
        {deliveryBranches.map((branch) => <path key={branch} d={branch} />)}
        <path d={"M 300 86 " + deliverySharedPath} />
      </g>
      <g className="delivery-route-stations">
        <circle cx="26" cy="47" r="5" /><circle cx="26" cy="125" r="5" />
        <circle className="delivery-route-destination" cx="485" cy="86" r="8" />
      </g>
      <g className="delivery-route-labels">
        <text x="26" y="28">เอกมัย</text>
        <text x="26" y="106">สุวรรณภูมิ</text>
        <text x="485" y="119" textAnchor="middle">แหลมฉบัง</text>
      </g>
      <g className="delivery-route-motion" aria-hidden="true">
        {deliveryBranches.map((branch, index) => <g key={branch} opacity="0">
          <RouteDocument />
          <animateMotion path={branch + " " + deliverySharedPath} begin={index ? "7s" : "0s"} dur={deliveryCycle}
            keyPoints="0;0;1;1" keyTimes="0;0.04;0.4;1" calcMode="linear" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;0.065;0.36;0.403;1"
            begin={index ? "7s" : "0s"} dur={deliveryCycle} repeatCount="indefinite" />
        </g>)}
        <circle className="delivery-route-pulse" cx="485" cy="86" r="9" opacity="0">
          <animate attributeName="r" values="9;9;15;15" keyTimes="0;0.77;0.95;1" dur="7s" repeatCount="indefinite" />
          <animate attributeName="opacity" values="0;0;0.65;0;0" keyTimes="0;0.75;0.79;0.95;1" dur="7s" repeatCount="indefinite" />
        </circle>
      </g>
      <g className="delivery-route-still" transform="translate(351 86)" aria-hidden="true"><RouteDocument /></g>
    </svg>
  </div>;
}

function Login({ onLogin, recovery, initialError, initialInfo }: { onLogin: (profile: Profile) => void; recovery?: Recovery; initialError: string; initialInfo: string }) {
  const [mode, setMode] = useState<"login" | "recover" | "password">(recovery ? "password" : "login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(initialError);
  const [artHovered, setArtHovered] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: "info" | "success"; message: string } | undefined>(
    () => initialInfo ? { tone: "success", message: initialInfo } : undefined,
  );
  const title = mode === "login" ? "เข้าสู่ระบบ" : mode === "recover" ? "ลืมรหัสผ่าน" : "ตั้งรหัสผ่าน";
  const submitLabel = mode === "login" ? "เข้าสู่ระบบ" : mode === "recover" ? "ส่งลิงก์ตั้งรหัสผ่าน" : "บันทึกรหัสผ่าน";
  const pendingLabel = mode === "login" ? "กำลังตรวจสอบบัญชี…" : mode === "recover" ? "กำลังขอลิงก์ตั้งรหัสผ่าน…" : "กำลังบันทึกรหัสผ่าน…";
  function change(next: "login" | "recover") { setMode(next); setError(""); setFeedback(undefined); setPassword(""); setShow(false); }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (mode === "password") {
      const invalid = staffPasswordError(password);
      if (invalid) { setError(invalid); return; }
    }
    setBusy(true); setError(""); setFeedback(undefined);
    try {
      if (mode === "login") onLogin(await send<Profile>("login", { email, password }));
      else if (mode === "recover") {
        await send("recover", { email });
        setFeedback({ tone: "info", message: "หากอีเมลนี้มีบัญชีอยู่ ให้ตรวจกล่องจดหมายและโฟลเดอร์สแปมเพื่อเปิดลิงก์ตั้งรหัสผ่านใหม่" });
      } else {
        await send("password", { ...recovery, password });
        change("login");
        setFeedback({ tone: "success", message: "ตั้งรหัสผ่านแล้ว เข้าสู่ระบบด้วยรหัสผ่านใหม่ได้เลย" });
      }
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <main className="login-layout">
    <aside className="login-art"
      onPointerEnter={event => {
        if (event.pointerType === "mouse") setArtHovered(true);
      }}
      onPointerLeave={() => setArtHovered(false)}
    >
      <Logo />
      <div className="login-artwork">
        <div className="package-art" aria-hidden="true">
          <div className="package-back" /><div className="package-paper"><span className="paper-symbol"><Package size={21} /></span><i /><i /><i /><b /></div>
          <div className="package-front"><span className="package-line" /><span className="barcode" /></div>
        </div>
        <LoginDeliveryRoute hovered={artHovered} />
      </div>
      <h2 className="art-copy">
        <span>จากเอกมัยถึงแหลมฉบัง</span>
        <span>ติดตามเอกสารได้ทุกซอง</span>
      </h2>
    </aside>
    <section className="login-main">
      <div className="login-mobile-brand">
        <Logo />
        <LoginDeliveryRoute />
      </div>
      <form className="login-form" onSubmit={submit}>
        <h1>{title}</h1>
        <p>{mode === "login" ? "ใช้บัญชีพนักงานเพื่อเปิดระบบรับส่งเอกสาร" : mode === "recover" ? "กรอกอีเมลที่ใช้เข้าสู่ระบบ" : "ตั้งรหัสผ่านใหม่อย่างน้อย " + minimumStaffPasswordLength + " ตัวอักษร"}</p>
        {error && <Notice>{error}</Notice>}
        {feedback && <Notice tone={feedback.tone}>{feedback.message}</Notice>}
        {mode !== "password" && <label className="field">อีเมล<input value={email} onChange={(e) => setEmail(e.target.value)} type="email" autoComplete="username" placeholder="name@company.com" required /></label>}
        {mode !== "recover" && <label className="field">รหัสผ่าน<span className="password-field">
          <input value={password} onChange={(e) => setPassword(e.target.value)} type={show ? "text" : "password"}
            minLength={mode === "password" ? minimumStaffPasswordLength : undefined}
            maxLength={mode === "password" ? maximumStaffPasswordBytes : undefined}
            autoComplete={mode === "password" ? "new-password" : "current-password"} required />
          <button type="button" className="icon-button" aria-label={show ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"} onClick={() => setShow(!show)}>{show ? <EyeOff size={18} /> : <Eye size={18} />}</button>
        </span></label>}
        {mode === "login" && <button className="text-button forgot" type="button" disabled={busy} onClick={() => change("recover")}>ลืมรหัสผ่าน</button>}
        <button className="button primary login-submit" data-mode={mode} disabled={busy}>{busy ? pendingLabel : submitLabel}</button>
        {mode !== "login" && <button className="text-button back-login" type="button" disabled={busy} onClick={() => change("login")}>กลับหน้าเข้าสู่ระบบ</button>}
      </form>
    </section>
  </main>;
}
function Modal({ title, children, onClose, image = false, sheet = false, restoreFocusTo }: {
  title: string; children: ReactNode; onClose: () => void; image?: boolean; sheet?: boolean; restoreFocusTo?: HTMLElement;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const owner = element.ownerDocument;
    const previousFocus = restoreFocusTo ?? owner.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (restoreFocusTo?.isConnected && !owner.querySelector("dialog[open]")) {
        restoreFocusTo.focus({ preventScroll: true });
        return;
      }
      requestAnimationFrame(() => {
        if (!(previousFocus instanceof HTMLElement) || !previousFocus.isConnected || owner.querySelector("dialog[open]")) return;
        if (owner.activeElement === owner.body || element.contains(owner.activeElement)) {
          previousFocus.focus({ preventScroll: true });
        }
      });
    };
  }, [restoreFocusTo]);
  const className = "modal" + (image ? " image-modal" : "") + (sheet ? " account-sheet" : "");
  return <dialog ref={dialog} onCancel={(event) => { event.preventDefault(); onClose(); }} className={className} aria-label={title}>
    <header><h2>{title}</h2><button className="icon-button" onClick={onClose} aria-label="ปิด"><X size={21} /></button></header>
    {children}
  </dialog>;
}
function Badge({ doc, day, acknowledgeReceipt = false }: { doc: DocumentRow; day: string; acknowledgeReceipt?: boolean }) {
  if (doc.trashed_at) return <span className="badge draft"><Trash2 size={13} aria-hidden />ในถังขยะ</span>;
  if (overdue(doc, day)) return <span className="badge late"><Clock3 size={13} aria-hidden />ค้างข้ามวัน</span>;
  return <span className={"badge " + doc.status + (acknowledgeReceipt && doc.status === "received" ? " badge-receipt" : "")}>
    {doc.status === "received" ? <Check size={13} aria-hidden /> : doc.status === "issue" ? <CircleAlert size={13} aria-hidden /> : <span className="status-dot" />}
    {statusNames[doc.status]}
  </span>;
}
const lineDeliveryLabels: Record<LineDelivery["state"], string> = {
  pending: "รอส่งเข้า LINE",
  sent: "ส่งเข้า LINE แล้ว",
  failed: "ส่งเข้า LINE ไม่สำเร็จ",
  unsent: "ยังไม่ได้ส่งเข้า LINE",
};
const lineDeliveryReasons: Record<NonNullable<LineDelivery["reason"]>, string> = {
  quota: "โควต้า LINE ไม่พอ",
  expired: "เลยเวลาของรอบส่งแล้ว",
  line: "ระบบส่งเข้า LINE ไม่สำเร็จ",
};
const lineDeliveryClock = new Intl.DateTimeFormat("th-TH", {
  timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function LineDeliveryBadge({ delivery, detail = false, showReason = false }: {
  delivery?: LineDelivery;
  detail?: boolean;
  showReason?: boolean;
}) {
  if (!delivery) return null;
  const { state, at, reason } = delivery;
  const Icon = state === "sent" ? Check : state === "failed" ? CircleAlert : state === "pending" ? Clock3 : undefined;
  return <span className="line-delivery" data-detail={detail}>
    <span className="line-delivery-badge" data-state={state}>
      {Icon && <Icon size={13} aria-hidden />} {lineDeliveryLabels[state]}
    </span>
    {at && <time className="line-delivery-time" dateTime={at}>· {state === "pending" && "รอบ "}{displayDay(at, detail)} {lineDeliveryClock.format(new Date(at))} น.</time>}
    {showReason && reason && <span className="line-delivery-time">· {lineDeliveryReasons[reason]}</span>}
  </span>;
}
function PaperEmpty({ title, text, action, tone }: { title: string; text: ReactNode; action?: ReactNode; tone?: "done" | "search" | "trash" }) {
  const Icon = tone === "done" ? Check : tone === "search" ? Search : tone === "trash" ? Trash2 : Inbox;
  return <div className="empty" data-tone={tone}><span className="empty-icon"><Icon size={23} strokeWidth={1.6} aria-hidden /></span><h2>{title}</h2><p>{text}</p>{action}</div>;
}
const customerOptions = ["AML", "SMS"] as const;
const originOptions = ["เอกมัย", "สุวรรณภูมิ"] as const;

function DocumentFields({ values, set, showCarrier = false, disabled = false }: {
  values: DocumentInput;
  set: (values: DocumentInput) => void;
  showCarrier?: boolean;
  disabled?: boolean;
}) {
  const field = (key: keyof DocumentInput) => ({ value: values[key], disabled, onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set({ ...values, [key]: event.target.value }) });
  return <div className={showCarrier ? "document-fields" : "document-fields send-fields"}>
    <DocumentChoiceField wide label="ชื่อลูกค้า" placeholder="เลือกหรือกรอกชื่อลูกค้า" customPlaceholder="ชื่อบริษัทหรือลูกค้า"
      options={customerOptions} value={values.customer} onChange={(customer) => set({ ...values, customer })} required disabled={disabled} maxLength={160} />
    {showCarrier && <label className="field">บริษัทขนส่ง<input {...field("carrier")} placeholder="ระบุชื่อบริษัทขนส่ง" required maxLength={100} /></label>}
    <DocumentChoiceField label="ส่งจาก" placeholder="เลือกจุดที่ส่งเอกสาร" customPlaceholder="ระบุจุดที่ส่งเอกสาร"
      options={originOptions} value={values.sent_from ?? ""} onChange={(sent_from) => set({ ...values, sent_from })} disabled={disabled} maxLength={100} />
    <label className="field">วันที่ส่ง<input type="date" {...field("sent_on")} required /></label>
    <label className="field span">หมายเหตุ<textarea {...field("notes")} placeholder="จุดรับหรือรายละเอียดเพิ่มเติม" maxLength={1000} rows={3} /></label>
  </div>;
}
type AttachmentPick = { file?: File; preview?: string; uploaded?: boolean; error?: string };
function UploadSlot({ kind, pick, disabled, onPick, onClear }: {
  kind: FileKind; pick: AttachmentPick; disabled: boolean; onPick: (file: File) => void; onClear: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const [justPicked, setJustPicked] = useState<File>();
  const name = kindNames[kind];
  const key = "upload-" + kind;
  return <div className="upload-slot" data-state={pick.error ? "failed" : pick.uploaded ? "stored" : pick.file ? "selected" : "needed"}>
    <div className="slot-name"><span className="slot-icon">{kind === "slip" ? <FileText size={18} /> : <Package size={18} />}</span><h3 id={key}>{name}</h3>
      {kind === "envelope" && <span className="slot-optional">ไม่บังคับ</span>}
      {(pick.file || pick.uploaded) && <span className={"attached" + (pick.uploaded ? " uploaded" : "")}>
        <Check size={15} key={pick.preview} className={pick.file && pick.file === justPicked ? "attachment-check" : undefined}
          onAnimationEnd={() => setJustPicked(undefined)} aria-hidden />{pick.uploaded ? "เก็บรูปแล้ว" : "เลือกรูปแล้ว"}
      </span>}</div>
    <input ref={ref} type="file" className="sr-only" accept={evidenceAccept} aria-labelledby={key} tabIndex={-1} disabled={disabled}
      onChange={(event) => {
        const file = event.target.files?.[0];
        if (file) {
          if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) setJustPicked(file);
          onPick(file);
        }
        event.target.value = "";
      }} />
    {pick.preview ? <div className="picked"><img src={pick.preview} alt={name} /><span>{pick.file?.name || name}</span></div> : <p className="file-help">JPG, PNG หรือ WebP ไม่เกิน 10 MB</p>}
    <div className="slot-buttons"><button type="button" className={"button secondary compact" + (pick.preview ? "" : " upload-trigger")} data-evidence-input={kind} disabled={disabled} onClick={() => ref.current?.click()}><Upload size={16} aria-hidden />{(pick.preview ? "เปลี่ยนรูป" : "อัปโหลด") + name}</button>
      {pick.file && !pick.uploaded && <button type="button" className="icon-button" disabled={disabled} aria-label={"เอา" + name + "ออก"} onClick={onClear}><X size={17} /></button>}</div>
    {pick.error && <small className="field-error" role="alert">{pick.error}</small>}
  </div>;
}
function NewDocument({ id, draft, active, onOpen, onCancel, onEdit, onSaving, onDraftStored, onResume, onNew }: {
  id: string; draft?: Detail; active: boolean; onOpen: (row: DocumentRow) => void; onCancel: () => void;
  onEdit: (dirty: boolean) => void; onSaving: (saving: boolean) => void; onDraftStored: () => void;
  onResume: (detail: Detail) => void; onNew: () => void;
}) {
  const [values, setValues] = useState<DocumentInput>(() => draft?.document || newInput());
  const [files, setFiles] = useState<Record<FileKind, AttachmentPick>>(() => ({
    slip: draft?.files.find((f) => f.kind === "slip") ? { uploaded: true, preview: filePath(id, "slip") } : {},
    envelope: draft?.files.find((f) => f.kind === "envelope") ? { uploaded: true, preview: filePath(id, "envelope") } : {},
  }));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [savedDraft, setSavedDraft] = useState(draft?.document);
  const [latest, setLatest] = useState<DraftSummary | null>(null);
  const [dirty, setDirty] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const storedKinds = useRef(new Set(draft?.files.map((file) => file.kind)));
  const objectUrls = useRef(new Set<string>());
  const hasSlip = Boolean(files.slip.file || files.slip.uploaded);
  const storedCount = storedKinds.current.size;
  useEffect(() => { const urls = objectUrls.current; return () => { for (const url of urls) URL.revokeObjectURL(url); urls.clear(); }; }, []);
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);
  useEffect(() => {
    if (!active || savedDraft) return;
    const controller = new AbortController();
    api<DraftSummary | null>("documents/latest-draft", { signal: controller.signal })
      .then((row) => { if (!controller.signal.aborted) setLatest(row); }).catch(() => {});
    return () => controller.abort();
  }, [active, savedDraft]);
  function markEdited(value: boolean) {
    setDirty(value);
    onEdit(value);
  }
  async function resume() {
    if (!latest || busy) return;
    setBusy("กำลังเปิดร่าง…");
    setError("");
    try {
      const detail = await api<Detail>("documents/" + latest.id);
      if (detail.document.status !== "draft") {
        setLatest(null);
        setError("ร่างนี้ถูกส่งแล้ว เปิดดูได้จากประวัติเอกสาร");
      } else onResume(detail);
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(""); }
  }
  function pick(kind: FileKind, file?: File) {
    const old = files[kind];
    if (file && !validEvidence(file)) {
      setFiles((current) => ({ ...current, [kind]: { ...old, error: "เลือกรูป JPG, PNG หรือ WebP ขนาดไม่เกิน 10 MB" } })); return;
    }
    if (old.preview?.startsWith("blob:")) { URL.revokeObjectURL(old.preview); objectUrls.current.delete(old.preview); }
    const preview = file && URL.createObjectURL(file);
    if (preview) objectUrls.current.add(preview);
    const existing = storedKinds.current.has(kind);
    setFiles((current) => ({ ...current, [kind]: file ? { file, preview } : existing ? { uploaded: true, preview: filePath(id, kind) } : {} }));
    markEdited(true);
    setError("");
  }
  async function persist(publish: boolean) {
    if (busy) return;
    setError("");
    if (!values.customer.trim()) { setError("เลือกหรือกรอกชื่อลูกค้าก่อนบันทึก"); return; }
    if (publish && !hasSlip) {
      setFiles((current) => ({ ...current, slip: { ...current.slip, error: slipRequired } }));
      const input = form.current?.querySelector<HTMLButtonElement>('[data-evidence-input="slip"]');
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ block: "center" });
      return;
    }
    if (!publish && files.slip.error === slipRequired) {
      setFiles((current) => ({ ...current, slip: { ...current.slip, error: undefined } }));
    }
    onSaving(true);
    setBusy("กำลังบันทึกข้อมูล…");
    const path = "documents/" + id;
    try {
      const { customer, tracking, sent_from, sent_on, notes } = values;
      const pickup = savedDraft && { carrier: savedDraft.carrier, expected_on: savedDraft.expected_on < sent_on ? sent_on : savedDraft.expected_on };
      const row = await send<DocumentRow>(path + "/draft", { customer, tracking, sent_from, sent_on, notes, ...pickup });
      if (row.status !== "draft") { onOpen(row); return; }
      setSavedDraft(row);
      onDraftStored();
      for (const kind of evidenceKinds) {
        const file = files[kind].file;
        if (!file || files[kind].uploaded) continue;
        setBusy("กำลังอัปโหลด" + kindNames[kind] + "…");
        try {
          await api(path + "/files/" + kind, { method: "PUT", body: file, headers: { "Content-Type": file.type } });
          storedKinds.current.add(kind);
          setFiles((current) => ({ ...current, [kind]: { ...current[kind], uploaded: true, error: undefined } }));
        } catch (error) {
          setFiles((current) => ({
            ...current,
            [kind]: { ...current[kind], error: "อัปโหลด" + kindNames[kind] + "ไม่สำเร็จ " + errorText(error) },
          }));
          setError("บันทึกข้อมูลร่างแล้ว ลองอัปโหลดรูปที่เหลืออีกครั้งด้วยปุ่มบันทึกร่างหรือส่งเข้าคิว");
          return;
        }
      }
      markEdited(false);
      if (!publish) return;
      setBusy("กำลังส่งเข้าคิว…");
      onOpen(await send<DocumentRow>(path + "/publish", {}));
    } catch (error) { setError(errorText(error)); }
    finally { setBusy(""); onSaving(false); }
  }
  return <form ref={form} className="new-form" onSubmit={(event) => { event.preventDefault(); void persist(true); }}>
    {!savedDraft && latest && <div className="draft-bar">
      <div><strong>ร่างล่าสุดของคุณ</strong><small>{latest.customer} · {latest.reference_no}</small></div>
      <button type="button" className="button secondary" disabled={Boolean(busy)} onClick={resume}>ทำต่อจากร่างล่าสุด</button>
    </div>}
    {savedDraft && <div className="draft-bar">
      <div role="status"><strong>{dirty ? "ร่างมีรายการที่ยังไม่ได้บันทึก" : "บันทึกร่างแล้ว"}</strong><small>{savedDraft.reference_no} · เก็บรูปแล้ว {storedCount} รูป</small></div>
      <button type="button" className="button secondary" disabled={Boolean(busy)} onClick={onNew}>เริ่มเอกสารใหม่</button>
    </div>}
    <div className="form-grid">
      <section className="form-panel"><div className="section-heading"><FileText aria-hidden size={20} /><h2>ข้อมูลเอกสาร</h2></div>
        <DocumentFields values={values} disabled={Boolean(busy)} set={(next) => { setValues(next); markEdited(true); }} />
      </section>
      <section className="form-panel">
        <div className="section-heading evidence-heading"><Layers3 aria-hidden size={20} /><h2>หลักฐานประกอบ</h2>
          <span className="evidence-count" data-complete={hasSlip} role="status">{hasSlip ? "มีสลิปแล้ว" : "รอสลิป"}</span>
        </div>
        <p className="section-caption">แนบรูปสลิปขนส่ง 1 รูปเพื่อส่งเข้าคิว</p>
        {evidenceKinds.map((kind) => <UploadSlot key={kind} kind={kind} pick={files[kind]} disabled={Boolean(busy)} onPick={(file) => pick(kind, file)} onClear={() => pick(kind)} />)}
      </section>
    </div>
    {error && <Notice>{error}</Notice>}
    {busy && <p className="draft-progress muted" role="status">{busy}</p>}
    <div className="form-footer"><button type="button" className="button secondary form-back" onClick={onCancel} disabled={Boolean(busy)}>กลับคิวรับเอกสาร</button>
      <button type="button" className="button secondary save-draft" disabled={Boolean(busy)} onClick={(event) => {
        if (event.currentTarget.form?.reportValidity()) void persist(false);
      }}>บันทึกร่าง</button>
      <button className="button primary" disabled={Boolean(busy)}>บันทึกและส่งเข้าคิว</button></div>
  </form>;
}
const eventIcons: Record<string, typeof Inbox> = {
  attach: Upload, replace_evidence: Upload, publish: Send, edit: FileText, received: Check, issue: CircleAlert,
  pending: RotateCcw, restore: RotateCcw, trash: Trash2, member_add: Users, member_update: ShieldCheck, member_delete: Trash2,
};
function History({ events, showReference = false }: { events: AuditEvent[]; showReference?: boolean }) {
  if (!events.length) return <p className="muted">ยังไม่มีประวัติ</p>;
  return <ol className="timeline">
    {events.map((event) => {
      const change = event.document_change?.details;
      const account = event.member_change?.account;
      const Icon = eventIcons[event.action] ?? Clock3;
      return <li key={event.id} data-event={event.action}><span className="timeline-icon"><Icon size={15} aria-hidden /></span><div>
      <div className="event-title"><strong>{eventNames[event.action] || event.action}</strong>
        {showReference && change?.reference_no && <span className="tracking">{change.reference_no}</span>}
        {showReference && account?.full_name && <span>{account.full_name}</span>}
      </div><small>{event.actor_name} <span aria-hidden="true">·</span> {displayMoment(event.created_at)}</small>
      {event.member_change && <dl className="audit-change">
        <div><dt>บัญชี</dt><dd>{!showReference && event.member_change.account.full_name}<small>{event.member_change.account.email}</small></dd></div>
        <div><dt>ก่อนแก้</dt><dd>{roles[event.member_change.before.role]} · {event.member_change.before.active ? "ใช้งาน" : "ปิดบัญชี"}</dd></div>
        <div><dt>หลังแก้</dt><dd>{roles[event.member_change.after.role]} · {event.member_change.after.active ? "ใช้งาน" : "ปิดบัญชี"}</dd></div>
      </dl>}
      {change?.evidence && <p>{change.evidence.replaced ? "เปลี่ยน" : "เพิ่ม"}{kindNames[change.evidence.kind]}</p>}
      {!!change?.fields?.length && <details className="audit-document-fields">
        <summary>ดูข้อมูลที่แก้ {change.fields.length} ช่อง</summary>
        <dl>{change.fields.map(({ field, before, after }) => <div key={field}>
          <dt>{documentFieldNames[field]}</dt>
          <dd><span className="audit-value-label">ก่อนแก้</span><span className={field === "tracking" ? "tracking" : undefined}>{before || "—"}</span></dd>
          <dd><span className="audit-value-label">หลังแก้</span><span className={field === "tracking" ? "tracking" : undefined}>{after || "—"}</span></dd>
        </div>)}</dl>
      </details>}
      {event.reason && <p>{event.action === "attach" ? kindNames[event.reason as FileKind] || event.reason : event.reason}</p>}</div></li>;
    })}
  </ol>;
}
function EvidenceThumb({ src, kind, onOpen }: { src: string; kind: FileKind; onOpen: () => void }) {
  const [unavailable, setUnavailable] = useState(false);
  return <button className="evidence-thumb" type="button" onClick={onOpen}>
    {unavailable ? <span className="evidence-preview-fallback"><FileText size={23} aria-hidden />เปิดดูรูปเต็ม</span> :
      <img src={src + "?preview=1"} alt="" loading="lazy" onError={() => setUnavailable(true)} />}
    <span className="evidence-caption"><span>{kindNames[kind]}</span><Maximize2 size={14} aria-hidden /></span>
  </button>;
}
function EvidenceViewer({ title, src, alt, onClose }: { title: string; src: string; alt: string; onClose: () => void }) {
  const stage = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState({ width: 0, height: 0 });
  const [photo, setPhoto] = useState({ width: 0, height: 0 });
  const [turns, setTurns] = useState(0);
  const [zoomStep, setZoomStep] = useState(0);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const measure = () => {
      // Use the stage's outer dimensions so scrollbars never affect the fit scale.
      setArea({ width: element.offsetWidth, height: element.offsetHeight });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, []);

  const sideways = turns % 2 !== 0;
  const rotatedWidth = sideways ? photo.height : photo.width;
  const rotatedHeight = sideways ? photo.width : photo.height;
  const ready = !failed && rotatedWidth > 0 && rotatedHeight > 0 && area.width > 0 && area.height > 0;
  const fit = ready ? Math.min(1, area.width / rotatedWidth, area.height / rotatedHeight) : 0;
  const scaleLimit = Math.max(1, fit * 4);
  const maximumStep = fit ? Math.ceil(Math.log(scaleLimit / fit) / Math.log(1.5)) : 0;
  const step = Math.min(zoomStep, maximumStep);
  const scale = Math.min(scaleLimit, fit * 1.5 ** step);
  const zoomPercent = ready ? Math.round(scale / fit * 100) : undefined;
  const imageSrc = attempt ? src + "?retry=" + attempt : src;

  useEffect(() => {
    const element = stage.current;
    if (!element || !ready) return;
    element.scrollLeft = (element.scrollWidth - element.clientWidth) / 2;
    element.scrollTop = (element.scrollHeight - element.clientHeight) / 2;
  }, [ready, step, turns]);

  function retry() {
    stage.current?.focus({ preventScroll: true });
    setFailed(false);
    setPhoto({ width: 0, height: 0 });
    setAttempt((value) => value + 1);
  }

  return <Modal image title={title} onClose={onClose}>
    <div className="full-evidence" ref={stage} tabIndex={ready ? 0 : -1} role="region" aria-label="พื้นที่แสดงรูป">
      {failed ? <div className="evidence-state">
        <p role="alert">เปิดรูปไม่ได้</p>
        <button type="button" className="button secondary compact" onClick={retry}><RotateCcw size={17} aria-hidden />ลองโหลดอีกครั้ง</button>
      </div> : !ready && <p className="evidence-state" role="status">กำลังโหลดรูป…</p>}
      <div className="evidence-canvas" style={{ width: rotatedWidth * scale, height: rotatedHeight * scale }}>
        <img key={attempt} src={imageSrc} alt={alt} hidden={!ready}
          style={{ width: photo.width * scale, height: photo.height * scale, transform: "translate(-50%, -50%) rotate(" + turns * 90 + "deg)" }}
          onLoad={(event) => { const image = event.currentTarget; setPhoto({ width: image.naturalWidth, height: image.naturalHeight }); }}
          onError={() => setFailed(true)} />
      </div>
    </div>
    <div className="evidence-toolbar">
      <div className="evidence-tools evidence-rotation" role="group" aria-label="หมุนรูป">
        <button type="button" className="button secondary compact" disabled={!ready} onClick={() => setTurns((value) => (value + 3) % 4)}><RotateCcw size={17} aria-hidden />หมุนซ้าย</button>
        <button type="button" className="button secondary compact" disabled={!ready} onClick={() => setTurns((value) => (value + 1) % 4)}><RotateCw size={17} aria-hidden />หมุนขวา</button>
      </div>
      <div className="evidence-tools evidence-zoom" role="group" aria-label="ขนาดรูป">
        <button type="button" className="button secondary compact tool-compact" disabled={!ready || step === 0} onClick={() => setZoomStep(step - 1)}><ZoomOut size={17} aria-hidden /><span>ย่อ</span></button>
        <span className="zoom-level" role="status">{zoomPercent !== undefined &&
          <><span className="sr-only">ระดับซูมเทียบกับพอดีจอ </span>{zoomPercent}%</>}
        </span>
        <button type="button" className="button secondary compact tool-compact" disabled={!ready || step === maximumStep} onClick={() => setZoomStep(step + 1)}><ZoomIn size={17} aria-hidden /><span>ขยาย</span></button>
        <button type="button" className="button secondary compact" disabled={!ready} onClick={() => setZoomStep(0)}><Maximize2 size={17} aria-hidden />พอดีจอ</button>
      </div>
      {ready ? <a className="button minimal compact evidence-download tool-compact" href={src} download title="ดาวน์โหลดรูป"><ArrowDownToLine size={17} aria-hidden /><span>ดาวน์โหลดรูป</span></a> :
        <button type="button" className="button minimal compact evidence-download tool-compact" disabled><ArrowDownToLine size={17} aria-hidden /><span>ดาวน์โหลดรูป</span></button>}
    </div>
  </Modal>;
}

const detailActions = {
  received: { title: "ยืนยันรับเอกสาร", button: "ยืนยันรับแล้ว", done: "ยืนยันรับเอกสารแล้ว" },
  issue: { title: "แจ้งปัญหา", button: "บันทึก", done: "บันทึกปัญหาแล้ว" },
  pending: { title: "ส่งกลับเข้าคิว", button: "บันทึก", done: "ส่งกลับเข้าคิวแล้ว" },
  edit: { title: "แก้ข้อมูลเอกสาร", button: "บันทึกการแก้ไข", done: "บันทึกข้อมูลแล้ว" },
  replace: { title: "แก้รูปหลักฐาน", button: "บันทึกรูป", done: "บันทึกรูปหลักฐานแล้ว" },
  trash: { title: "ย้ายเอกสารเข้าถังขยะ", button: "ยืนยันย้ายเข้าถังขยะ", done: "ย้ายเอกสารเข้าถังขยะแล้ว" },
  restore: { title: "กู้คืนเอกสาร", button: "ยืนยันกู้คืน", done: "กู้คืนเอกสารแล้ว" },
};
type DetailAction = keyof typeof detailActions;
function DetailPanel({ id, day, fromList, profile, managed, showYear, onClose, onChange, onDraft }: {
  id: string; day: string; fromList: boolean; profile: Profile; managed: boolean; showYear: boolean;
  onClose: () => void; onChange: (message: string, close?: boolean) => void; onDraft: (detail: Detail) => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const [detail, setDetail] = useState<Detail>();
  const [loadError, setLoadError] = useState("");
  const [revision, setRevision] = useState(0);
  const [dialog, setDialog] = useState<DetailAction | FileKind>();
  const [replacement, setReplacement] = useState<{ kind: FileKind; file?: File; preview?: string }>();
  const [reason, setReason] = useState("");
  const [values, setValues] = useState<DocumentInput>(newInput);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [acknowledgeReceipt, setAcknowledgeReceipt] = useState(false);
  const path = documentPath(id, managed);
  const preview = replacement?.preview;
  useEffect(() => { back.current?.focus(); }, []);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  useEffect(() => {
    const controller = new AbortController();
    api<Detail>(path, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) { setDetail(data); setLoadError(""); }
    }).catch((error) => {
      if (!controller.signal.aborted) setLoadError(errorText(error));
    });
    return () => controller.abort();
  }, [path, revision]);
  function open(mode: DetailAction | FileKind) {
    setDialog(mode); setError(""); setReason("");
    if (mode === "edit" && detail) setValues(detail.document);
  }
  function closeDialog() {
    if (saving) return;
    setDialog(undefined); setReplacement(undefined);
  }
  const doc = detail?.document;
  const action = dialog === "slip" || dialog === "envelope" ? undefined : dialog;
  const canShip = !managed && (profile.role === "shipping" || profile.role === "admin");
  const canEdit = profile.role === "admin" || profile.role === "cs" && doc?.status !== "received";
  const canManage = managed && profile.role === "admin";
  const changesArchived = action === "trash" || action === "restore";
  const needsReason = action === "trash" || action === "issue" || action === "pending" ||
    (action === "edit" || action === "replace") && doc?.status === "received";
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving || !action) return;
    if (action === "edit" && !values.customer.trim()) { setError("เลือกหรือกรอกชื่อลูกค้าก่อนบันทึก"); return; }
    if (needsReason && !reason.trim()) { setError("กรอกเหตุผลก่อนบันทึก"); return; }
    if (action === "replace" && !replacement?.file) { setError("เลือกรูปหลักฐานก่อนบันทึก"); return; }
    setSaving(true); setError("");
    try {
      if (action === "replace" && replacement?.file) {
        await api(path + "/files/" + replacement.kind, {
          method: "PUT", body: replacement.file, headers: {
            "Content-Type": replacement.file.type, "X-Trackdoc-Change-Reason": encodeURIComponent(reason.trim()),
          },
        });
      } else {
        const updated = action === "edit" ? await send<DocumentRow>(path + "/edit", {
          ...values, expected_on: values.expected_on < values.sent_on ? values.sent_on : values.expected_on, reason,
        }, "PATCH") : changesArchived ? await send<DocumentRow>(path + "/" + action, { reason }) :
          await send<DocumentRow>(path + "/status", { status: action, reason });
        setDetail((current) => current && { ...current, document: updated });
        setAcknowledgeReceipt(action === "received" && updated.status === "received");
      }
      onChange(detailActions[action].done, changesArchived);
      setReplacement(undefined);
      setDialog(undefined); setRevision((value) => value + 1);
    } catch (error) { setError(errorText(error)); }
    finally { setSaving(false); }
  }
  const restoredStatus = doc && (overdue({ status: doc.status, sent_on: doc.sent_on }, day) ? "ค้างข้ามวัน" : statusNames[doc.status]);
  const replacementExists = detail?.files.some((file) => file.kind === replacement?.kind);
  return <aside className={"detail-panel" + (fromList ? " detail-enter" : "")} aria-label="รายละเอียดเอกสาร">
    <header className="detail-head">
      <div className="detail-identity"><span className="detail-kicker">รายละเอียดเอกสาร</span>
        <h2 className={doc ? "detail-customer" : undefined}>{doc?.customer || "เปิดรายการ"}</h2>
        {doc && <>
          <div className="detail-reference"><span className="tracking">{doc.reference_no}</span>
            <Badge doc={doc} day={day} acknowledgeReceipt={acknowledgeReceipt} /></div>
          <LineDeliveryBadge delivery={doc.line_delivery} detail showReason={profile.role === "admin"} />
        </>}
      </div>
      <button ref={back} type="button" className="button secondary compact detail-back" onClick={onClose}>
        <ChevronLeft size={18} aria-hidden="true" />ย้อนกลับ
      </button>
    </header>
    {loadError && <div className="detail-body"><Notice>{loadError}</Notice><button className="button secondary" onClick={() => { setLoadError(""); setRevision((value) => value + 1); }}><RotateCcw size={17} />ลองอีกครั้ง</button></div>}
    {!doc && !loadError && <p className="detail-body muted" role="status">กำลังโหลดเอกสาร…</p>}
    {doc && detail && <div className="detail-body">
      <dl className="facts">{doc.sent_from && <div><dt>ส่งจาก</dt><dd>{doc.sent_from}</dd></div>}{doc.carrier && doc.carrier !== "—" && <div><dt>บริษัทขนส่ง</dt><dd>{doc.carrier}</dd></div>}
        {doc.tracking && <div><dt>เลข Tracking</dt><dd className="tracking">{doc.tracking}</dd></div>}
        <div><dt>วันที่ส่ง</dt><dd>{displayDay(doc.sent_on, showYear)}</dd></div>
        {doc.trashed_at && <div><dt>ย้ายเข้าถังขยะเมื่อ</dt><dd>{displayMoment(doc.trashed_at)}</dd></div>}
        {doc.received_at && <div><dt>รับจริง</dt><dd>{displayMoment(doc.received_at)}</dd></div>}</dl>
      {doc.notes && <p className="detail-note">{doc.notes}</p>}
      <section className="detail-section"><h3>หลักฐาน</h3><div className="evidence-gallery">
        {evidenceKinds.map((kind) => {
          const exists = detail.files.some((file) => file.kind === kind);
          return <div className="evidence-card" key={kind}>
            {exists ? <EvidenceThumb key={revision} src={filePath(id, kind, managed)} kind={kind} onOpen={() => open(kind)} /> :
              <div className="evidence-none"><FileText size={18} /><span>{kindNames[kind]}</span><small>ยังไม่ได้แนบ</small></div>}
            {canManage && !doc.trashed_at && <button type="button" className="button secondary compact"
              aria-label={(exists ? "เปลี่ยน" : "เพิ่ม") + kindNames[kind]}
              onClick={() => { setReplacement({ kind }); open("replace"); }}><Upload size={15} aria-hidden />{exists ? "เปลี่ยนรูป" : "เพิ่มรูป"}</button>}
          </div>;
        })}
      </div></section>
      {canManage ? <div className="detail-actions">
        {doc.trashed_at ? <button type="button" className="button primary" onClick={() => open("restore")}><RotateCcw size={17} aria-hidden />กู้คืนเอกสาร</button> :
          <><button type="button" className="button primary" onClick={() => open("edit")}>แก้ข้อมูล</button>
            <button type="button" className="button remove-action" onClick={() => open("trash")}><Trash2 size={17} aria-hidden />ย้ายเข้าถังขยะ</button></>}
      </div> : doc.status === "draft" ? canEdit && doc.created_by === profile.user_id && <div className="detail-actions">
        <button className="button primary" onClick={() => onDraft(detail)}>ทำต่อจากร่าง</button>
      </div> : <div className="detail-actions">
        {canShip && doc.status !== "received" && <button className="button primary" onClick={() => open("received")}><Check size={18} />ยืนยันรับเอกสาร</button>}
        {canShip && doc.status === "pending" && <button className="button secondary" onClick={() => open("issue")}>แจ้งปัญหา</button>}
        {(canShip && doc.status === "issue" || profile.role === "admin" && doc.status === "received") && <button className="button secondary" onClick={() => open("pending")}>ส่งกลับเข้าคิว</button>}
        {canEdit && <button className="button secondary" onClick={() => open("edit")}>แก้ข้อมูล</button>}
      </div>}
      <section className="detail-section"><h3>{managed ? "ประวัติรายการ" : "ประวัติการส่งมอบ"}</h3><History events={detail.events} /></section>
    </div>}
    {(dialog === "envelope" || dialog === "slip") && <EvidenceViewer key={dialog} title={kindNames[dialog]} src={filePath(id, dialog, managed)}
      alt={kindNames[dialog] + " " + (doc?.reference_no || "")} onClose={() => setDialog(undefined)} />}
    {action && <Modal title={action === "replace" && replacement ? (replacementExists ? "เปลี่ยน" : "เพิ่ม") + kindNames[replacement.kind] : detailActions[action].title} onClose={closeDialog}>
      <form onSubmit={submit} className="modal-form">
        {dialog === "edit" ? <DocumentFields values={values} set={setValues} showCarrier disabled={saving} /> : <div className="confirm-document" data-action={action}>
          <p className="confirm-identity"><strong>{doc?.customer}</strong><span className="tracking">{doc?.reference_no}</span></p>
          {dialog === "received" && doc?.sent_from && <p>ส่งจาก <strong>{doc.sent_from}</strong></p>}
          {dialog === "received" && doc?.tracking && <p>เลข Tracking <strong className="tracking">{doc.tracking}</strong></p>}
        </div>}
        {action === "trash" && <p className="muted">รายการนี้จะออกจากคิวและประวัติ ผู้ดูแลกู้คืนได้จากแท็บถังขยะ</p>}
        {action === "restore" && <p className="muted">เอกสารจะกลับมาในสถานะ {restoredStatus} พร้อมรูปหลักฐานและประวัติ</p>}
        {action === "replace" && replacement && <label className="field">รูปหลักฐานใหม่
          <input type="file" accept={evidenceAccept} required disabled={saving} onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            setError("");
            if (file && !validEvidence(file)) {
              event.currentTarget.value = "";
              setReplacement({ kind: replacement.kind });
              setError("เลือกรูป JPG, PNG หรือ WebP ขนาดไม่เกิน 10 MB");
              return;
            }
            setReplacement({ kind: replacement.kind, file, preview: file ? URL.createObjectURL(file) : undefined });
          }} />
          <small className="muted">JPG, PNG หรือ WebP ไม่เกิน 10 MB</small>
          {replacement.preview && <img className="replacement-preview" src={replacement.preview} alt="ตัวอย่างรูปใหม่" />}
        </label>}
        {needsReason && <label className="field">เหตุผล<textarea required disabled={saving} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} /></label>}
        {error && <Notice>{error}</Notice>}
        <footer className="modal-actions"><button type="button" className="button secondary" disabled={saving} onClick={closeDialog}>ยกเลิก</button>
          <button className={"button " + (action === "trash" ? "confirm-delete" : "primary")} disabled={saving}>{saving ? "กำลังบันทึก…" : detailActions[action].button}</button></footer>
      </form>
    </Modal>}
  </aside>;
}
function ChangePassword({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    const invalid = staffPasswordError(next);
    if (invalid) { setError(invalid); return; }
    if (next !== confirm) { setError("รหัสผ่านใหม่และช่องยืนยันไม่ตรงกัน"); return; }
    setError(""); setBusy(true);
    try { await send("account/password", { current, next }); onDone(); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <Modal title="เปลี่ยนรหัสผ่าน" onClose={onClose}>
    <form className="modal-form" onSubmit={submit}>
      <label className="field">รหัสผ่านปัจจุบัน<input type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} required /></label>
      <label className="field">รหัสผ่านใหม่<input type="password" autoComplete="new-password" value={next} minLength={minimumStaffPasswordLength} maxLength={maximumStaffPasswordBytes} onChange={e => setNext(e.target.value)} required />
        <small className="muted">อย่างน้อย {minimumStaffPasswordLength} ตัวอักษร</small></label>
      <label className="field">ยืนยันรหัสผ่านใหม่<input type="password" autoComplete="new-password" value={confirm} maxLength={maximumStaffPasswordBytes} onChange={e => setConfirm(e.target.value)} required /></label>
      {error && <Notice>{error}</Notice>}
      <footer className="modal-actions"><button type="button" className="button secondary" onClick={onClose} disabled={busy}>ยกเลิก</button>
        <button className="button primary" disabled={busy}>{busy ? "กำลังบันทึก…" : "บันทึกรหัสผ่าน"}</button></footer>
    </form>
  </Modal>;
}
function QueueCount({ count = 0, withClock = false }: { count?: number; withClock?: boolean }) {
  if (count < 1) return null;
  const description = "ยังไม่ได้รับ " + count + " รายการ";
  return <span className="nav-queue-count" title={description}>
    {withClock && <Clock3 size={13} aria-hidden />}
    <span aria-hidden>{count > 99 ? "99+" : count}</span>
    <span className="sr-only"> {description}</span>
  </span>;
}

function NavigationMark({ kind, children, check = false }: { kind: "queue" | "send" | "history" | "manage" | "users" | "account"; children: ReactNode; check?: boolean }) {
  return <span className={"nav-icon nav-icon-" + kind} aria-hidden="true">
    {children}
    {check ? <Check className="nav-icon-check" size={13} strokeWidth={3.5} /> : <span className="nav-icon-accent" />}
  </span>;
}

function MobileNavigation({ view, canDraft, accountOpen, queueCount, onNavigate, onAccount }: {
  view: View; canDraft: boolean; accountOpen: boolean; queueCount?: number;
  onNavigate: (view: View) => void; onAccount: () => void;
}) {
  return <nav className="mobile-nav" aria-label="เมนูหลักบนมือถือ">
    <button type="button" className="mobile-tab" aria-label={queueCount ? "คิวรับ ยังไม่ได้รับ " + queueCount + " รายการ" : undefined}
      aria-current={view === "queue" ? "page" : undefined} onClick={() => onNavigate("queue")}>
      <span className="mobile-queue-icon"><NavigationMark kind="queue" check><ClipboardList size={22} /></NavigationMark><QueueCount count={queueCount} /></span>
      <span>คิวรับ</span>
    </button>
    {canDraft && <button type="button" className="mobile-tab" aria-label={views.new} aria-current={view === "new" ? "page" : undefined} onClick={() => onNavigate("new")}>
      <NavigationMark kind="send"><Send size={22} /></NavigationMark><span className="send-tab-label" aria-hidden><span>ส่ง</span><span>เอกสาร</span></span>
    </button>}
    <button type="button" className="mobile-tab" aria-current={view === "history" ? "page" : undefined} onClick={() => onNavigate("history")}>
      <NavigationMark kind="history"><Archive size={22} /></NavigationMark><span>ประวัติ</span>
    </button>
    <button type="button" className="mobile-tab" aria-current={view === "admin" || view === "manage" ? "page" : undefined} aria-haspopup="dialog" aria-expanded={accountOpen} onClick={onAccount}>
      <NavigationMark kind="account"><CircleUserRound size={22} /></NavigationMark><span>บัญชี</span>
    </button>
  </nav>;
}

type LineDigestStatus = {
  configured: boolean;
  startsOn: string | null;
  runs: { digest_day: string; state: string; total: number; updated_at: string }[];
};
type LineConnection = {
  state: "connected" | "unconfigured" | "inaccessible" | "unavailable";
  groupName?: string;
  checkedAt?: string;
};
const lineConnectionLabels = {
  connected: "เชื่อมต่ออยู่",
  unconfigured: "ยังไม่ได้ตั้งค่า",
  inaccessible: "บอทเข้าถึงกลุ่มไม่ได้",
  unavailable: "ตรวจการเชื่อมต่อไม่ได้",
  checking: "กำลังตรวจสอบ",
};
const lineRunLabels: Record<string, string> = {
  sent: "LINE รับคำขอแล้ว", empty: "ไม่มีเอกสาร", quota: "โควต้าไม่พอ",
  failed: "ส่งไม่สำเร็จ", retry: "ยังส่งไม่ครบ", sending: "กำลังส่ง",
};

function LineDigestPanel() {
  const [data, setData] = useState<LineDigestStatus>();
  const [settingsFailed, setSettingsFailed] = useState(false);
  const [settingsVersion, reloadSettings] = useState(0);
  const [connection, setConnection] = useState<LineConnection>();
  const [checking, setChecking] = useState(false);
  const [checkVersion, recheck] = useState(0);
  const configured = data?.configured;
  useEffect(() => {
    const controller = new AbortController();
    api<LineDigestStatus>("admin/line", { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setData(value); })
      .catch(() => { if (!controller.signal.aborted) setSettingsFailed(true); });
    return () => controller.abort();
  }, [settingsVersion]);
  useEffect(() => {
    if (!configured) return;
    const controller = new AbortController();
    setChecking(true);
    api<LineConnection>("admin/line/connection", { signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setConnection(value); })
      .catch(() => { if (!controller.signal.aborted) setConnection({ state: "unavailable" }); })
      .finally(() => { if (!controller.signal.aborted) setChecking(false); });
    return () => controller.abort();
  }, [configured, checkVersion]);
  function refreshConnection() {
    if (settingsFailed) {
      setSettingsFailed(false);
      reloadSettings((value) => value + 1);
    } else if (configured) {
      setChecking(true);
      recheck((value) => value + 1);
    }
  }
  const connectionState = settingsFailed ? "unavailable" : !data || checking ? "checking" :
    !configured ? "unconfigured" : connection?.state ?? "checking";
  const groupLabel = connection?.groupName ? "กลุ่ม " + connection.groupName :
    configured ? "กลุ่มปลายทางที่ตั้งค่าไว้" : connectionState === "unconfigured" ? "รอตั้งค่ากลุ่มปลายทาง" : "";

  return <section className="queue-panel line-digest-panel" aria-labelledby="line-connection-heading">
    <div className="line-connection-main">
      <div className="line-connection-identity">
        <span className="line-connection-icon"><MessageCircleMore size={22} aria-hidden /></span>
        <div className="line-connection-copy">
          <div className="line-connection-title">
            <h2 id="line-connection-heading">การเชื่อมต่อ LINE</h2>
            <span className="line-connection-badge" data-state={connectionState} role="status">
              {connectionState === "connected" && <Check size={13} aria-hidden />}
              {lineConnectionLabels[connectionState]}
            </span>
          </div>
          {groupLabel && <p>{groupLabel}</p>}
        </div>
      </div>
      <div className="line-connection-actions">
        <button className="button secondary compact" type="button" disabled={checking || (!configured && !settingsFailed)}
          onClick={refreshConnection}><RotateCw size={16} aria-hidden />ตรวจการเชื่อมต่อ</button>
        {connection?.checkedAt && <span className="line-checked-at">ตรวจล่าสุด <time dateTime={connection.checkedAt}>{displayMoment(connection.checkedAt)} น.</time></span>}
      </div>
    </div>
    <div className="line-connection-footer">
      <div className="line-connection-schedule">
        <Clock3 size={17} aria-hidden /><strong>รอบส่งอัตโนมัติ</strong>
        {data && <span className="line-connection-badge" data-state={data.startsOn ? "connected" : undefined}>
          {data.startsOn ? "เปิดอยู่" : "ปิดอยู่"}
        </span>}
        <span className="line-checked-at">08:00 น. เวลาไทย</span>
      </div>
      <details className="line-history">
        <summary>ประวัติการส่ง <ChevronDown size={16} aria-hidden /></summary>
        <div className="line-digest-content">
          {data?.runs.length ? <ul aria-label="ประวัติการส่ง LINE">
            {data.runs.map((run) => <li key={run.digest_day + run.updated_at}>
              <strong>{displayDay(run.digest_day, true)}</strong><span>{lineRunLabels[run.state] ?? run.state} · {run.total} รายการ</span>
            </li>)}
          </ul> : <p className="muted">{settingsFailed ? "โหลดประวัติไม่ได้" : data ? "ยังไม่มีประวัติรอบส่ง" : "กำลังโหลดประวัติ…"}</p>}
        </div>
      </details>
    </div>
  </section>;
}

function Workspace({ profile, onLogout }: { profile: Profile; onLogout: (notice?: string) => void }) {
  const [view, setView] = useState<View>("queue");
  const activeView = useRef<View>("queue");
  const [entry, setEntry] = useState<{ id: string; draft?: Detail }>();
  const entryEdited = useRef(false);
  const entrySaving = useRef(false);
  const [filter, setFilter] = useState<Filter>("queue");
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [showDates, setShowDates] = useState(false);
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<ListingResult>();
  const [day, setDay] = useState(localDay);
  const [counterResult, setCounterResult] = useState<{ day: string; revision: number; refresh: number; counts: Counts }>();
  const [counterRefresh, setCounterRefresh] = useState(0);
  const [openedDetail, setOpenedDetail] = useState<{ id: string; fromList: boolean }>();
  const selection = openedDetail?.id;
  const queuePanel = useRef<HTMLElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const dateButton = useRef<HTMLButtonElement>(null);
  const [refreshCue, setRefreshCue] = useState(0);
  const refreshSequence = useRef(0);
  const detailTrigger = useRef<{ id: string; control: "name" | "arrow" }>(undefined);
  const returnToList = useRef(false);
  const [revision, setRevision] = useState(0);
  const [flash, setFlash] = useState<Flash>();
  const logoutRetry = useRef<HTMLButtonElement>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [accountOpen, setAccountOpen] = useState(false);
  const [changePassword, setChangePassword] = useState(false);
  const canDraft = profile.role !== "shipping";
  const listView = view === "queue" || view === "history" || view === "manage";
  const datesActive = Boolean(from || to);
  const draft = entry?.draft;
  const counts = counterResult?.day === day ? counterResult.counts : undefined;
  const queueCount = counterResult?.revision === revision ? counts?.queue : undefined;
  const countersCurrent = Boolean(counts) && counterResult?.revision === revision && counterResult.refresh === counterRefresh;
  // Render only the response for the current request, including before the effect runs.
  const request = useMemo(() => ({
    view, revision, day, params: new URLSearchParams({ filter, page: String(page), q: query, from, to }),
  }), [view, revision, day, filter, page, query, from, to]);
  const list = result?.request === request ? result.data : undefined;
  const problem = result?.request === request ? result.error : undefined;
  const loading = !list && !problem;
  const countersReady = !listView || result?.request === request;

  useEffect(() => {
    const url = new URL(window.location.href);
    const id = url.searchParams.get("document");
    if (!id || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return;
    url.searchParams.delete("document");
    window.history.replaceState(window.history.state, "", url);
    setOpenedDetail({ id, fromList: false });
  }, []);

  useEffect(() => {
    const checkDay = () => setDay(localDay());
    const refreshOnReturn = () => {
      if (document.visibilityState !== "visible") return;
      checkDay();
      if (activeView.current === "queue" || activeView.current === "history" || activeView.current === "manage") {
        setRevision((value) => value + 1);
      } else setCounterRefresh((value) => value + 1);
    };
    const timer = window.setInterval(checkDay, 60_000);
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", refreshOnReturn); };
  }, []);

  useEffect(() => {
    if (request.view !== "queue" && request.view !== "history" && request.view !== "manage") return;
    const controller = new AbortController();
    const path = request.view === "manage" ? "admin/documents?" : "documents?";
    api<Listing>(path + request.params, { signal: controller.signal }).then((data) => {
      if (controller.signal.aborted) return;
      setResult({ request, data });
      if (!data.rows.length && page > 1) setPage(Math.max(1, Math.ceil(data.total / 20)));
    }).catch((error) => {
      if (!controller.signal.aborted) {
        setResult({ request, error: errorText(error) });
        if (error instanceof RequestError && error.status === 401) onLogout();
      }
    });
    return () => controller.abort();
  }, [request, page, onLogout]);

  // Let the list request refresh the session cookie first, without re-counting on filter changes.
  useEffect(() => {
    if (!countersReady || countersCurrent) return;
    const controller = new AbortController();
    api<Counts>("documents/counts", { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setCounterResult({ day, revision, refresh: counterRefresh, counts: data });
    }).catch((error) => {
      if (!controller.signal.aborted && error instanceof RequestError && error.status === 401) onLogout();
    });
    return () => controller.abort();
  }, [countersReady, countersCurrent, revision, day, counterRefresh, onLogout]);

  useEffect(() => {
    if (selection || !returnToList.current) return;
    returnToList.current = false;
    const trigger = detailTrigger.current;
    detailTrigger.current = undefined;
    const panel = queuePanel.current;
    const original = trigger && panel?.querySelector<HTMLButtonElement>(
      'tr[data-document-id="' + CSS.escape(trigger.id) + '"] [data-detail-trigger="' + trigger.control + '"]',
    );
    (original || searchField.current)?.focus();
  }, [selection]);

  useEffect(() => {
    if (flash?.tone === "error") logoutRetry.current?.focus();
  }, [flash]);

  function nav(next: View) {
    if (next === "queue" && activeView.current !== "queue") setCounterRefresh((value) => value + 1);
    activeView.current = next;
    detailTrigger.current = undefined;
    setView(next); setOpenedDetail(undefined);
    setSearch(""); setQuery(""); setFrom(""); setTo(""); setShowDates(false); setPage(1);
    setRefreshCue(0);
    setFilter(next === "history" || next === "manage" ? "all" : "queue");
    if (next === "new") setEntry((current) => current ?? { id: crypto.randomUUID() });
  }
  function navigateMobile(next: View) {
    if (next !== view || selection) nav(next);
    window.scrollTo(0, 0);
  }
  function filterBy(next: Filter) { setFilter(next); setPage(1); setOpenedDetail(undefined); }
  function openDetail(doc: DocumentRow, control: "name" | "arrow", fromList = true) {
    detailTrigger.current = { id: doc.id, control };
    setOpenedDetail({ id: doc.id, fromList });
  }
  function closeDetail() {
    returnToList.current = true;
    setOpenedDetail(undefined);
  }
  function openDraft(detail: Detail) {
    if (entry?.id === detail.document.id) { nav("new"); return; }
    if (entrySaving.current) {
      nav("new");
      return;
    }
    if (entryEdited.current && !window.confirm("ต้องการเปิดร่างอื่นโดยทิ้งข้อมูลและรูปที่ยังไม่ได้บันทึกหรือไม่?")) return;
    entryEdited.current = false;
    nav("new");
    setEntry({ id: detail.document.id, draft: detail });
  }
  function startNewDraft() {
    if (entryEdited.current && !window.confirm("ต้องการเริ่มเอกสารใหม่โดยทิ้งข้อมูลและรูปที่ยังไม่ได้บันทึกหรือไม่?")) return;
    entryEdited.current = false;
    setEntry({ id: crypto.randomUUID() });
    window.scrollTo(0, 0);
  }
  function onSaved(row: DocumentRow) {
    entryEdited.current = false;
    setEntry(undefined);
    if (activeView.current === "new") {
      nav("queue");
      openDetail(row, "name", false);
      window.scrollTo(0, 0);
    }
    setFlash({ tone: "dispatch", reference: row.reference_no });
    setRevision((v) => v + 1);
  }
  function refreshList() {
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) setRefreshCue(++refreshSequence.current);
    setRevision((value) => value + 1);
  }
  function clearSearch() {
    setSearch(""); setQuery(""); setPage(1); setOpenedDetail(undefined);
    searchField.current?.focus();
  }
  function clearDates() {
    setFrom(""); setTo(""); setPage(1);
    dateButton.current?.focus();
  }
  function emptyList() {
    if (query) return <PaperEmpty tone="search" title="ไม่พบเอกสารที่ค้นหา"
      text={<>ไม่มีรายการตรงกับ <strong>“{query}”</strong> ในตัวกรองที่ใช้</>}
      action={<button className="button secondary" onClick={clearSearch}>ล้างคำค้น</button>} />;
    if (datesActive) return <PaperEmpty tone="search" title="ไม่มีเอกสารในช่วงวันที่นี้" text="ลองเลือกช่วงวันที่อื่นเพื่อดูรายการ"
      action={!showDates && <button className="button secondary" onClick={clearDates}>ล้างช่วงวันที่</button>} />;
    if (filter === "trash") return <PaperEmpty tone="trash" title="ถังขยะว่าง" text="เมื่อย้ายเอกสารเข้าถังขยะ คุณจะกลับมากู้คืนจากที่นี่ได้" />;
    const queueComplete = counts?.queue === 0 && counts.received > 0;
    if (view === "queue" && filter === "queue") return <PaperEmpty tone={queueComplete ? "done" : undefined}
      title={queueComplete ? "รับเอกสารครบแล้ว" : "ยังไม่มีเอกสารรอรับ"}
      text={queueComplete ? "ตอนนี้ไม่มีเอกสารที่ต้องรับต่อ" : "เมื่อทีม CS ส่งเอกสารเข้าคิว รายการจะปรากฏที่นี่"}
      action={canDraft && <button className="button secondary" onClick={() => nav("new")}><Plus size={18} />{views.new}</button>} />;
    if (filter === "overdue") return <PaperEmpty tone="done" title="ไม่มีงานค้างข้ามวัน" text="ตอนนี้ไม่มีเอกสารรอรับที่ผ่านมาครบ 2 วันจากวันที่ส่ง" />;
    if (filter === "received") return <PaperEmpty title="ยังไม่มีเอกสารที่รับแล้ว" text="เอกสารจะปรากฏที่นี่เมื่อทีม Shipping ยืนยันรับ" />;
    return <PaperEmpty title="ไม่มีเอกสารในมุมมองนี้" text="ลองเลือกสถานะอื่นเพื่อดูรายการ" />;
  }
  async function logout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try { await send("logout", {}); onLogout(); }
    catch (error) { setFlash({ tone: "error", message: "ออกจากระบบไม่สำเร็จ " + errorText(error) }); }
    finally { setLoggingOut(false); }
  }
  const today = new Intl.DateTimeFormat("th-TH", { timeZone: "Asia/Bangkok", weekday: "long", day: "numeric", month: "long" }).format(new Date());
  return <div className="workspace">
    <aside className="rail">
      <Logo />
      <nav aria-label="เมนูหลัก">
        <div className="rail-group" role="group" aria-label="งานเอกสาร">
        <button className={view === "queue" ? "nav-current" : ""} aria-current={view === "queue" ? "page" : undefined} onClick={() => nav("queue")}>
          <NavigationMark kind="queue" check><ClipboardList size={19} /></NavigationMark><span>{views.queue}</span><QueueCount count={queueCount} withClock />
        </button>
        {canDraft && <button className={view === "new" ? "nav-current" : ""} aria-current={view === "new" ? "page" : undefined} onClick={() => nav("new")}><NavigationMark kind="send"><Send size={19} /></NavigationMark>{views.new}</button>}
        <button className={view === "history" ? "nav-current" : ""} aria-current={view === "history" ? "page" : undefined} onClick={() => nav("history")}><NavigationMark kind="history"><Archive size={19} /></NavigationMark>ประวัติเอกสาร</button>
        </div>
        {profile.role === "admin" && <div className="rail-group rail-admin" role="group" aria-label="สำหรับผู้ดูแลระบบ">
          <button className={view === "manage" ? "nav-current" : ""} aria-current={view === "manage" ? "page" : undefined} onClick={() => nav("manage")}><NavigationMark kind="manage"><FolderCog size={19} /></NavigationMark>{views.manage}</button>
          <button className={view === "admin" ? "nav-current" : ""} aria-current={view === "admin" ? "page" : undefined} onClick={() => nav("admin")}><NavigationMark kind="users"><Users size={19} /></NavigationMark>{views.admin}</button>
        </div>}
      </nav>
      <div className="rail-footer">
        <div className="profile-mark" aria-hidden="true">{profile.full_name.trim().slice(0, 1)}</div>
        <div><strong>{profile.full_name}</strong><small>{roles[profile.role]}</small></div>
        <button className="icon-button" aria-label="ออกจากระบบ" title="ออกจากระบบ" onClick={logout} disabled={loggingOut}><LogOut size={19} /></button>
        <button className="rail-change-password" onClick={() => setChangePassword(true)}><KeyRound size={16} />เปลี่ยนรหัสผ่าน</button>
      </div>
    </aside>
    <div className="station">
      <header className="topbar"><div className="mobile-workspace-brand"><Logo /></div>
        <span className="topbar-label"><span className="local-dot" />เอกมัย <span className="route-line" /> แหลมฉบัง</span>
        <span className="topbar-date"><CalendarDays aria-hidden size={16} />{today}</span>
      </header>
      <main className="station-main" id="main">
        <div className="page-heading">
          <div><h1>{view === "new" && <Send className="mobile-send-icon" size={24} aria-hidden />}{draft && view === "new" ? "แก้ร่างเอกสาร" : views[view]}</h1><p>{
            view === "queue" ? "ตรวจงานที่ต้องรับและติดตามเอกสารที่ยังค้าง" : view === "new" ? "ลงข้อมูลและแนบหลักฐานเพื่อส่งให้ทีม Shipping" :
              view === "history" ? "ย้อนดูรายการที่เคยส่งและตรวจสถานะการรับ" :
              view === "manage" ? "ค้นหา แก้ข้อมูล และกู้คืนเอกสารจากถังขยะ" : "จัดการบัญชีพนักงานและตรวจประวัติการเปลี่ยนแปลง"}</p></div>
          {(view === "queue" || view === "history") && canDraft && <button className="button primary" onClick={() => nav("new")}><Plus size={19} />{views.new}</button>}
        </div>
        {flash && <div className="flash">
          {flash.tone === "dispatch" ? <DispatchReceipt key={flash.reference} reference={flash.reference} /> :
            <Notice tone={flash.tone}>{flash.message}</Notice>}
          <button className="icon-button" aria-label="ปิดข้อความ" onClick={() => setFlash(undefined)}><X size={17} /></button>
          {flash.tone === "error" && <button ref={logoutRetry} className="button secondary compact flash-retry" onClick={logout} disabled={loggingOut}>
            {loggingOut ? "กำลังออกจากระบบ…" : "ลองออกจากระบบอีกครั้ง"}
          </button>}
        </div>}
        {view === "manage" && !selection && <LineDigestPanel />}
        {listView && <div className={"board " + (selection ? "detail-open" : "")}>
          <section ref={queuePanel} className="queue-panel" aria-label="รายการเอกสาร">
            <div className="queue-controls">
              {view === "queue" && <><p className="queue-scope" id="queue-scope"><strong>ภาพรวมทุกช่วงวันที่</strong><span>คิวที่ยังเปิดรวมรายการรอรับและมีปัญหา</span></p>
              <div className="queue-tabs document-tabs queue-status-tabs" role="group" aria-label="กรองสถานะ" aria-describedby="queue-scope">
                {queueTabs.map((tab) => <button type="button" key={tab.key} aria-pressed={filter === tab.key} className={filter === tab.key ? "tab-active" : ""} onClick={() => filterBy(tab.key)}>
                  <span>{tab.title}</span><span className={counts?.[tab.key] && tab.tone ? "counter counter-" + tab.tone : "counter"}>{counts?.[tab.key] ?? "—"}</span></button>)}
              </div></>}
              {view === "manage" && <div className="management-filter-bar">
                <div className="queue-tabs document-tabs management-tabs" role="group" aria-label="กรองเอกสารที่จัดการ">
                {managementFilters.filter((tab) => tab !== "trash").map((tab) => <button key={tab} type="button" aria-pressed={tab === filter}
                  className={tab === filter ? "tab-active" : ""} onClick={() => filterBy(tab)}>
                  {managementTabNames[tab]}
                </button>)}
                </div>
                <button className="button secondary compact management-trash" type="button" aria-pressed={filter === "trash"} onClick={() => filterBy("trash")}>
                  <Trash2 size={15} aria-hidden />{managementTabNames.trash}
                </button>
              </div>}
              <div className={"search-row" + (view === "history" ? " history-search" : "")}>
                <div className="search-main">
                  <label className="search-hint" htmlFor="document-search">ค้นหาจากชื่อ เลขอ้างอิง หรือจุดส่ง</label>
                  <form className="search" onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); setPage(1); setOpenedDetail(undefined); }}>
                    <Search size={18} aria-hidden /><input id="document-search" ref={searchField} value={search} onChange={(e) => { setSearch(e.target.value); if (!e.target.value) { setQuery(""); setPage(1); } }} maxLength={100} />
                    <button className="button minimal compact" type="submit">ค้นหา</button>
                  </form>
                </div>
                <button ref={dateButton} className={"button secondary filter-button" + (datesActive ? " filter-active" : "")}
                  aria-expanded={showDates} onClick={() => setShowDates(!showDates)}>
                  <FilterIcon size={17} aria-hidden /><span>{datesActive ? "กรองวันที่อยู่" : "ช่วงวันที่"}</span>
                </button>
                <button className="icon-button refresh-button" aria-label="โหลดรายการล่าสุด" title="โหลดรายการล่าสุด" onClick={refreshList}>
                  <RotateCcw key={refreshCue} size={18} className={refreshCue ? "refresh-cue" : undefined} onAnimationEnd={() => setRefreshCue(0)} aria-hidden />
                </button>
              </div>
              {showDates && <div className="date-filters"><label className="field">วันที่ส่งตั้งแต่<input type="date" value={from} max={to || undefined} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></label>
                <label className="field">ถึงวันที่<input aria-label="ถึงวันที่" type="date" value={to} min={from || undefined} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></label>
                <button className="text-button" type="button" onClick={clearDates}>ล้างช่วงวันที่</button></div>}
              {view === "history" && <div className="queue-tabs document-tabs history-tabs" role="group" aria-label="กรองประวัติ">
                {(["all","received","issue",...(canDraft ? ["draft"] : [])] as Filter[]).map((tab) => <button key={tab} type="button" aria-pressed={tab === filter} className={tab === filter ? "tab-active" : ""} onClick={() => filterBy(tab)}>{tab === "all" ? "ทุกสถานะ" : statusNames[tab as keyof typeof statusNames]}</button>)}
              </div>}
              {(query || (!showDates && datesActive)) && <div className="applied-filters" role="group" aria-label="ตัวกรองที่ใช้">
                {query && <button className="active-filter" type="button" onClick={clearSearch} aria-label={"ล้างคำค้น " + query}><span>คำค้น <strong>{query}</strong></span><X size={15} aria-hidden /></button>}
                {!showDates && datesActive && <button className="active-filter" type="button" onClick={clearDates} aria-label="ล้างช่วงวันที่">
                  <span>{from && to ? displayDay(from, true) + " – " + displayDay(to, true) : from ? "ตั้งแต่ " + displayDay(from, true) : "ถึง " + displayDay(to, true)}</span><X size={15} aria-hidden />
                </button>}
              </div>}
            </div>
            {problem && <div className="queue-error"><Notice>{problem}</Notice><button className="button secondary" onClick={() => setRevision((v) => v + 1)}>ลองอีกครั้ง</button></div>}
            {loading && <div className="queue-loading muted" role="status">กำลังโหลดรายการ…</div>}
            {!problem && <div aria-busy={loading}>
              {list && <p className="result-scope" role="status">ผลในมุมมองนี้ <strong>{list.total} รายการ</strong></p>}
              {list && !list.rows.length && emptyList()}
              {!!list?.rows.length && <div className="table-shell"><table className="document-table"><thead><tr><th scope="col">เอกสาร / ลูกค้า</th><th scope="col">ส่งจาก</th><th scope="col">วันที่ส่ง</th><th scope="col">สถานะ</th><th scope="col"><span className="sr-only">เปิดเอกสาร</span></th></tr></thead>
                <tbody>{list.rows.map((doc) => <tr key={doc.id} data-document-id={doc.id} className={(overdue(doc, day) ? "row-late " : "") + (doc.id === selection ? "row-selected" : "")}>
                  <td><button type="button" className="row-name" data-detail-trigger="name" aria-expanded={doc.id === selection} onClick={() => openDetail(doc, "name")}><strong>{doc.customer}</strong><span className="tracking">{doc.reference_no}</span><LineDeliveryBadge delivery={doc.line_delivery} /><span className="row-sent mobile-field">ส่ง {displayDay(doc.sent_on, view !== "queue")}</span></button></td>
                  <td><strong>{doc.sent_from || "—"}</strong></td>
                  <td className="date-cell">{displayDay(doc.sent_on, view !== "queue")}</td><td className="status-cell"><Badge doc={doc} day={day} /></td>
                  <td className="open-cell"><button className="icon-button" data-detail-trigger="arrow" aria-expanded={doc.id === selection} onClick={() => openDetail(doc, "arrow")} aria-label={"เปิด " + doc.reference_no}><ChevronRight size={19} /></button></td>
                </tr>)}</tbody></table></div>}
              {list && list.total > 20 && <div className="queue-footer"><span>{((page - 1) * 20 + 1) + "–" + Math.min(page * 20, list.total) + " จาก " + list.total + " รายการ"}</span>
                <div><button className="icon-button" disabled={page <= 1} onClick={() => setPage(page - 1)} aria-label="หน้าก่อน"><ChevronLeft size={18} /></button>
                  <button className="icon-button" disabled={page * 20 >= list.total} onClick={() => setPage(page + 1)} aria-label="หน้าถัดไป"><ChevronRight size={18} /></button></div></div>}
            </div>}
          </section>
          {openedDetail && <DetailPanel key={openedDetail.id} id={openedDetail.id} day={day} fromList={openedDetail.fromList} profile={profile} managed={view === "manage"} showYear={view !== "queue"} onClose={closeDetail}
            onChange={(message, close) => { if (close) closeDetail(); setFlash({ tone: "success", message }); setRevision((v) => v + 1); }}
            onDraft={openDraft} />}
        </div>}
        {entry && canDraft && <div hidden={view !== "new"}>
          <NewDocument key={entry.id} id={entry.id} draft={draft} active={view === "new"} onOpen={onSaved} onCancel={() => nav("queue")}
            onEdit={(dirty) => { entryEdited.current = dirty; }} onSaving={(saving) => { entrySaving.current = saving; }}
            onDraftStored={() => setRevision((value) => value + 1)} onResume={(detail) => { if (activeView.current === "new") openDraft(detail); }}
            onNew={startNewDraft} />
        </div>}
        {view === "admin" && profile.role === "admin" && <Admin profile={profile} />}
        {changePassword && <ChangePassword onClose={() => setChangePassword(false)}
          onDone={() => onLogout("เปลี่ยนรหัสผ่านแล้ว เข้าสู่ระบบด้วยรหัสผ่านใหม่ได้เลย")} />}
      </main>
    </div>
    <MobileNavigation view={view} canDraft={canDraft} accountOpen={accountOpen} queueCount={queueCount} onNavigate={navigateMobile} onAccount={() => setAccountOpen(true)} />
    {accountOpen && <Modal title="บัญชี" sheet onClose={() => setAccountOpen(false)}>
      <div className="account-body">
        <div className="account-identity">
          <div className="profile-mark" aria-hidden>{profile.full_name.trim().slice(0, 1)}</div>
          <div><strong>{profile.full_name}</strong><small>{roles[profile.role]}</small></div>
        </div>
        {profile.role === "admin" && <div className="account-group" role="group" aria-label="สำหรับผู้ดูแลระบบ"><button type="button" aria-current={view === "manage" ? "page" : undefined} onClick={() => { setAccountOpen(false); navigateMobile("manage"); }}>
          <NavigationMark kind="manage"><FolderCog size={19} /></NavigationMark>{views.manage}
        </button>
        <button type="button" aria-current={view === "admin" ? "page" : undefined} onClick={() => { setAccountOpen(false); navigateMobile("admin"); }}>
          <NavigationMark kind="users"><Users size={19} /></NavigationMark>{views.admin}
        </button></div>}
        <div className="account-group" role="group" aria-label="บัญชีของคุณ">
        <button type="button" onClick={() => { setAccountOpen(false); setChangePassword(true); }}>
          <KeyRound size={19} aria-hidden />เปลี่ยนรหัสผ่าน
        </button>
        <button type="button" onClick={() => { setAccountOpen(false); void logout(); }} disabled={loggingOut}>
          <LogOut size={19} aria-hidden />ออกจากระบบ
        </button>
        </div>
      </div>
    </Modal>}
  </div>;
}

function Admin({ profile }: { profile: Profile }) {
  const [mode, setMode] = useState<"members" | "audit">("members");
  const [members, setMembers] = useState<Profile[]>([]);
  const [events, setEvents] = useState<{rows: AuditEvent[];total: number}>({ rows: [], total: 0 });
  const [offset, setOffset] = useState(0);
  const [canInvite, setCanInvite] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dialog, setDialog] = useState<Profile | "invite" | "create">();
  const [deleteDialog, setDeleteDialog] = useState<{ target: Profile; trigger: HTMLButtonElement }>();
  const [reason, setReason] = useState("");
  const [role, setRole] = useState<Role>("cs");
  const [active, setActive] = useState(true);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [notice, setNotice] = useState("");
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError("");
    const opts = { signal: controller.signal };
    const request = mode === "members" ? api<{ rows: Profile[]; inviteEnabled: boolean }>("admin/members", opts).then((r) => { setMembers(r.rows); setCanInvite(r.inviteEnabled); }) :
      api<{ rows: AuditEvent[]; total: number }>("admin/audit?offset=" + offset, opts).then(setEvents);
    request.catch((error) => { if (!controller.signal.aborted) setError(errorText(error)); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [mode, revision, offset]);
  const creating = dialog === "create";
  const adding = typeof dialog === "string";
  const deleteTarget = deleteDialog?.target;
  function open(selected: NonNullable<typeof dialog>) {
    setRole(typeof selected === "string" ? "cs" : selected.role);
    setActive(typeof selected === "string" || selected.active);
    setReason(""); setFormError(""); setName(""); setEmail("");
    setNewPassword(""); setShowPassword(false); setDialog(selected);
  }
  function closeDialog() {
    setNewPassword(""); setShowPassword(false); setDialog(undefined);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!dialog || busy) return;
    setFormError("");
    if (creating) {
      const invalid = staffPasswordError(newPassword);
      if (invalid) { setFormError(invalid); return; }
    }
    setBusy(true);
    try {
      if (dialog === "create") {
        await send("admin/members/create", { name, email, role, password: newPassword });
        const displayName = name.trim() || email.trim().split("@")[0].slice(0, 120);
        setNotice("สร้างบัญชี " + displayName + " แล้ว · " + roles[role]);
      } else if (dialog === "invite") {
        await send("admin/members", { name, email, role });
        setNotice("ส่งคำเชิญแล้ว");
      } else {
        await send("admin/members/" + dialog.user_id, { role, active, reason }, "PATCH");
        setNotice("บันทึกสิทธิ์ " + dialog.full_name + " แล้ว · " + roles[role]);
      }
      closeDialog(); setRevision((v) => v + 1);
    } catch (error) { setFormError(errorText(error)); }
    finally { setBusy(false); }
  }
  async function deleteAccount(event: FormEvent) {
    event.preventDefault();
    if (!deleteTarget || busy) return;
    setBusy(true); setFormError("");
    try {
      await api("admin/members/" + deleteTarget.user_id, { method: "DELETE" });
      setNotice("ลบบัญชี " + deleteTarget.full_name + " แล้ว");
      setMembers((rows) => rows.filter((staff) => staff.user_id !== deleteTarget.user_id));
      setDeleteDialog(undefined);
      setRevision((value) => value + 1);
    } catch (error) { setFormError(errorText(error)); }
    finally { setBusy(false); }
  }
  return <section className="admin-panel">
    <div className="admin-controls"><div className="queue-tabs" aria-label="หน้าจัดการ">
      <button aria-pressed={mode === "members"} className={mode === "members" ? "tab-active" : ""} onClick={() => setMode("members")}>บัญชีพนักงาน</button>
      <button aria-pressed={mode === "audit"} className={mode === "audit" ? "tab-active" : ""} onClick={() => setMode("audit")}>บันทึกการเปลี่ยนแปลง</button>
    </div>{mode === "members" && <div className="staff-actions">
      {canInvite && <button className="button secondary" onClick={() => open("invite")}>เชิญทางอีเมล</button>}
      <button className="button primary" onClick={() => open("create")}><Plus size={18} />สร้างบัญชี</button>
    </div>}</div>
    {notice && <div className="admin-note"><Notice tone="success">{notice}</Notice></div>}
    {error && <div className="admin-note"><Notice>{error}</Notice><button className="button secondary" onClick={() => setRevision((v) => v + 1)}>ลองอีกครั้ง</button></div>}
    {loading ? <p className="admin-note muted" role="status">กำลังโหลด…</p> : !error && (mode === "members" ?
      <div className="admin-main">
        {!canInvite && <p className="muted"><ShieldCheck size={16} aria-hidden /> รอผู้ดูแลตั้งค่าการส่งคำเชิญ</p>}
        <ul className="staff-list">{members.map((staff) => <li key={staff.user_id}>
          <div className="staff-identity"><div><strong>{staff.full_name}</strong><span>{roles[staff.role]}</span></div><small>{staff.email}</small>
            <small className="staff-capabilities">{roleDescriptions[staff.role]}</small></div>
          <span className={staff.active ? "badge received" : "badge draft"}>{staff.active ? "ใช้งาน" : "ปิดบัญชี"}</span>
          {staff.user_id !== profile.user_id && <div className="staff-row-actions">
            <button className="button secondary compact" onClick={() => open(staff)}>แก้สิทธิ์</button>
            <button className="button remove-action compact" aria-label={"ลบบัญชี " + staff.full_name}
              onClick={(event) => { setFormError(""); setDeleteDialog({ target: staff, trigger: event.currentTarget }); }}>ลบบัญชี</button>
          </div>}</li>)}</ul>
      </div> : <div className="admin-main"><History events={events.rows} showReference />{events.total > 30 && <div className="pagination"><button type="button" className="button secondary" disabled={!offset} onClick={() => setOffset(offset - 30)}>ก่อนหน้า</button>
        <button type="button" className="button secondary" disabled={offset + 30 >= events.total} onClick={() => setOffset(offset + 30)}>ถัดไป</button></div>}</div>)}
    {dialog && <Modal title={dialog === "create" ? "สร้างบัญชีพนักงาน" : dialog === "invite" ? "เชิญพนักงาน" : "แก้สิทธิ์ " + dialog.full_name} onClose={() => { if (!busy) closeDialog(); }}>
      <form className="modal-form" onSubmit={submit}>
        {adding && <><label className="field">อีเมลพนักงาน<input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          {creating && <label className="field">รหัสผ่านเริ่มต้น<span className="password-field">
            <input type={showPassword ? "text" : "password"} autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={minimumStaffPasswordLength} maxLength={maximumStaffPasswordBytes} required />
            <button type="button" className="icon-button" aria-label={showPassword ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"} onClick={() => setShowPassword(!showPassword)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button>
          </span><small className="muted">อย่างน้อย {minimumStaffPasswordLength} ตัวอักษร</small></label>}
          <label className="field">{creating ? "ชื่อแสดงผล (ถ้ามี)" : "ชื่อพนักงาน"}<input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} required={!creating} /></label></>}
        <label className="field">บทบาท<select aria-describedby="staff-role-description" value={role} onChange={(e) => setRole(e.target.value as Role)}>{Object.entries(roles).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
        <p className="muted staff-role-description" id="staff-role-description">{roleDescriptions[role]}</p>
        {!adding && <><label className="check-field"><input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} />อนุญาตให้เข้าระบบ</label>
          <label className="field">เหตุผล<textarea value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required rows={3} /></label></>}
        {formError && <Notice>{formError}</Notice>}
        <footer className="modal-actions"><button type="button" className="button secondary" onClick={closeDialog} disabled={busy}>ยกเลิก</button>
          <button className="button primary" disabled={busy}>{busy ? "กำลังดำเนินการ…" : creating ? "สร้างบัญชี" : dialog === "invite" ? "ส่งคำเชิญ" : "บันทึกสิทธิ์"}</button></footer>
      </form>
    </Modal>}
    {deleteDialog && <Modal title="ยืนยันการลบบัญชี" restoreFocusTo={deleteDialog.trigger} onClose={() => { if (!busy) setDeleteDialog(undefined); }}>
      <form className="modal-form" onSubmit={deleteAccount}>
        <div className="delete-account-identity"><strong>{deleteDialog.target.full_name}</strong><span className="muted">{deleteDialog.target.email}</span></div>
        <p>บัญชีนี้จะเข้าใช้งานไม่ได้และกู้คืนไม่ได้ ระบบเก็บชื่อผู้ปฏิบัติงานไว้ในประวัติเอกสาร</p>
        {formError && <Notice>{formError}</Notice>}
        <footer className="modal-actions">
          <button type="button" className="button secondary" onClick={() => setDeleteDialog(undefined)} disabled={busy}>ยกเลิก</button>
          <button className="button confirm-delete" disabled={busy}>{busy ? "กำลังลบบัญชี…" : "ยืนยันลบบัญชี"}</button>
        </footer>
      </form>
    </Modal>}
  </section>;
}

export default function Trackdoc() {
  const [profile, setProfile] = useState<Profile>();
  const [ready, setReady] = useState(false);
  const [recovery, setRecovery] = useState<Recovery>();
  const [error, setError] = useState("");
  const [loginNotice, setLoginNotice] = useState("");
  const [signedOut] = useState(() => (notice = "") => { setLoginNotice(notice); setProfile(undefined); });
  useEffect(() => {
    const url = new URL(window.location.href);
    const hash = new URLSearchParams(url.hash.slice(1));
    const accessToken = hash.get("access_token");
    const refreshToken = hash.get("refresh_token");
    if (accessToken && refreshToken && (hash.get("type") === "invite" || hash.get("type") === "recovery")) {
      setRecovery({ accessToken, refreshToken });
      window.history.replaceState(null, "", url.pathname);
      setReady(true);
      return;
    }
    if (url.searchParams.has("password") || hash.has("error")) {
      window.history.replaceState(null, "", url.pathname);
      setError("ลิงก์ตั้งรหัสผ่านหมดอายุหรือเปิดไม่ได้ กรุณาขอลิงก์ใหม่");
    }
    api<Profile>("session").then(setProfile).catch((error) => {
      if (error instanceof RequestError && error.status !== 401) setError(error.message);
    }).finally(() => setReady(true));
  }, []);
  if (!ready) return <div className="boot" role="status"><Logo /><span>กำลังเปิดระบบ…</span></div>;
  return profile ? <Workspace profile={profile} onLogout={signedOut} /> : <Login onLogin={setProfile} recovery={recovery} initialError={error} initialInfo={loginNotice} />;
}
