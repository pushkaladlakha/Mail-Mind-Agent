/**
 * Local-path twin of backend/imap_identity.py: keep the rules in step with it.
 * Finds the mailbox owner's real name from their own mail without changing read status
 * (mailboxes are opened read-only and imapflow fetches headers with BODY.PEEK).
 *   1. Sent folder `From`, latest 10.  2. INBOX `To`/`Cc`, latest 30.  3. null.
 */
import type { ImapFlow } from "imapflow";
import type { AddressObject } from "mailparser";

const SENT_FALLBACK_NAMES = ["sent", "inbox.sent", "sent items", "sent messages", "inbox/sent"];

export function cleanDisplayName(raw: string | undefined, userEmail: string): string | null {
  let name = (raw ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .trim();
  if (!name) return null;
  const local = userEmail.split("@")[0].toLowerCase();
  const lowered = name.toLowerCase();
  if (name.includes("@") || lowered === userEmail.toLowerCase() || lowered === local) return null;
  if (name === name.toUpperCase() && name !== name.toLowerCase()) {
    name = lowered.replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase());
  }
  return name;
}

/** Same address, or same local part on the user's domain or one of its subdomains. */
function addressesMatch(candidate: string | undefined, userEmail: string): boolean {
  const c = (candidate ?? "").trim().toLowerCase();
  const u = userEmail.trim().toLowerCase();
  if (!c.includes("@") || !u.includes("@")) return false;
  if (c === u) return true;
  const [cLocal, cDomain] = [c.slice(0, c.lastIndexOf("@")), c.slice(c.lastIndexOf("@") + 1)];
  const [uLocal, uDomain] = [u.slice(0, u.lastIndexOf("@")), u.slice(u.lastIndexOf("@") + 1)];
  return cLocal === uLocal && (cDomain === uDomain || cDomain.endsWith("." + uDomain));
}

async function scan(
  client: ImapFlow,
  path: string,
  fields: ("from" | "to" | "cc")[],
  limit: number,
  userEmail: string,
): Promise<string | null> {
  const { simpleParser } = await import("mailparser");
  const lock = await client.getMailboxLock(path, { readOnly: true });
  try {
    const total = client.mailbox ? client.mailbox.exists : 0;
    if (!total) return null;
    const headers: Buffer[] = [];
    for await (const msg of client.fetch(`${Math.max(1, total - limit + 1)}:${total}`, {
      headers: fields,
    })) {
      if (msg.headers) headers.push(msg.headers);
    }
    for (const raw of headers.reverse()) {
      const parsed = await simpleParser(raw);
      for (const field of fields) {
        const value = parsed[field] as AddressObject | AddressObject[] | undefined;
        for (const group of value ? (Array.isArray(value) ? value : [value]) : []) {
          for (const addr of group.value) {
            if (!addressesMatch(addr.address, userEmail)) continue;
            const name = cleanDisplayName(addr.name, userEmail);
            if (name) return name;
          }
        }
      }
    }
    return null;
  } finally {
    lock.release();
  }
}

/** The real display name, or null. Never throws. Call after INBOX work is done. */
export async function findDisplayName(client: ImapFlow, userEmail: string): Promise<string | null> {
  try {
    const boxes = await client.list();
    const sent =
      boxes.find((b) => b.specialUse === "\\Sent") ??
      boxes.find((b) => SENT_FALLBACK_NAMES.includes(b.path.toLowerCase()));
    if (sent) {
      const name = await scan(client, sent.path, ["from"], 10, userEmail);
      if (name) return name;
    }
  } catch (err) {
    console.warn("[imap-identity] Sent lookup failed:", err);
  }
  try {
    return await scan(client, "INBOX", ["to", "cc"], 30, userEmail);
  } catch (err) {
    console.warn("[imap-identity] INBOX lookup failed:", err);
    return null;
  }
}
