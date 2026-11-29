import { localDay, statusNames } from "./trackdoc";

export type DigestEntry = {
  id: string;
  reference_no: string;
  customer: string;
  status: "pending" | "issue" | "received";
  slip: string | null;
  envelope: string | null;
};

type Component = Record<string, unknown>;
type Message =
  | { type: "text"; text: string }
  | { type: "flex"; altText: string; contents: Component }
  | { type: "image"; originalContentUrl: string; previewImageUrl: string };
export type DigestPart = { key: string; messages: Message[]; documentIds?: string[] };

export function previousBangkokDay(now: Date) {
  return localDay(new Date(now.getTime() - 86_400_000));
}

export function buildDigest(
  day: string, entries: DigestEntry[], origin: string,
  urls: Array<{ slip?: string; envelope?: string }>, sample = false,
): DigestPart[] {
  if (!entries.length) return [];
  const date = new Intl.DateTimeFormat("th-TH", {
    day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Bangkok",
  }).format(new Date(day + "T12:00:00+07:00"));
  const title = (sample ? "ทดสอบ · " : "") + "Trackdoc · เอกสารวันที่ " + date;
  const totals = { pending: 0, issue: 0, received: 0 };
  const cardSets: Component[][] = [[]];
  const maxCarouselBytes = 48_000;
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    totals[entry.status]++;
    const to = new URL("/", origin);
    if (!sample) to.searchParams.set("document", entry.id);
    const evidence = (["slip", "envelope"] as const).map((kind) => {
      const url = urls[i][kind];
      return {
        type: "box", layout: "vertical", flex: 1, spacing: "xs", contents: [
          { type: "text", text: kind === "slip" ? "สลิป" : "หน้าซอง", size: "xs", color: "#475D60" },
          url ? { type: "image", url, size: "full", aspectRatio: "1:1", aspectMode: "fit", backgroundColor: "#F2EEE7" }
            : { type: "text", text: "ดูใน Trackdoc", wrap: true, size: "xs", color: "#475D60" },
        ],
      };
    });
    const card = {
      type: "bubble", size: "mega",
      body: {
        type: "box", layout: "vertical", spacing: "sm", paddingAll: "16px", contents: [
          { type: "text", text: (i + 1) + "/" + entries.length + " · " + entry.reference_no, size: "xs", color: "#475D60" },
          { type: "text", text: entry.customer, size: "lg", weight: "bold", wrap: true, color: "#103339" },
          { type: "text", text: statusNames[entry.status], size: "sm", weight: "bold",
            color: entry.status === "issue" ? "#A44032" : entry.status === "received" ? "#236342" : "#655019" },
          { type: "box", layout: "horizontal", spacing: "sm", contents: evidence },
        ],
      },
      footer: {
        type: "box", layout: "vertical", contents: [{
          type: "button", style: "primary", color: "#103339", height: "sm",
          action: { type: "uri", label: sample ? "เปิด Trackdoc" : "ดูรูปเต็มใน Trackdoc", uri: to.href },
        }],
      },
    };
    const current = cardSets[cardSets.length - 1];
    const size = new TextEncoder().encode(JSON.stringify({ type: "carousel", contents: [...current, card] })).length;
    if (current.length >= 12 || (current.length && size > maxCarouselBytes)) cardSets.push([card]);
    else current.push(card);
  }
  const result: DigestPart[] = [];
  let entryOffset = 0;
  for (let i = 0; i < cardSets.length; i += 4) {
    const text = i === 0
      ? title + "\nเอกมัย → แหลมฉบัง\nทั้งหมด " + entries.length + " รายการ · รอรับ " + totals.pending + " · มีปัญหา " +
        totals.issue + " · รับแล้ว " + totals.received + "\nปัดดูสลิปและหน้าซองของแต่ละรายการด้านล่าง"
      : title + "\nการ์ดเอกสารชุดต่อ";
    const batch = cardSets.slice(i, i + 4);
    const count = batch.reduce((sum, cards) => sum + cards.length, 0);
    result.push({
      key: crypto.randomUUID(),
      documentIds: entries.slice(entryOffset, entryOffset + count).map(({ id }) => id),
      messages: [{ type: "text", text }, ...batch.map((contents): Message => ({
        type: "flex", altText: title + " · รูปหลักฐาน", contents: { type: "carousel", contents },
      }))],
    });
    entryOffset += count;
  }
  return result;
}
