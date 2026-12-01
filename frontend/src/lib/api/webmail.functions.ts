import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import tls from "tls";
import { localMode } from "@/lib/local-mode";

function getBackendUrl(): string | undefined {
  if (localMode) throw new Error("The hosted webmail path is disabled in local mode.");
  if (typeof process !== "undefined") {
    if (process.env.BACKEND_API_URL) {
      return process.env.BACKEND_API_URL;
    }
    // Direct references to process.env are statically replaced by Vite/bundlers at build time
    if (process.env.VERCEL === "1" || process.env.VERCEL === "true" || process.env.NODE_ENV === "production") {
      return "https://mail-mind-agent.onrender.com";
    }
  }
  return undefined;
}

async function postBackend(url: string, payload: unknown, caller: string) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    console.error(`[${caller}] Proxy responded with status ${response.status}:`, detail);
    throw new Error(`Proxy error! Status ${response.status}: ${detail || "No response details"}`);
  }
  return response.json();
}

export const verifyWebmailCredentials = createServerFn({ method: "POST" })
  .inputValidator(z.object({
    email: z.string().email(),
    password: z.string().min(1),
    imapHost: z.string().default("mailstore.iitd.ac.in"),
    imapPort: z.number().default(993)
  }))
  .handler(async ({ data }) => {
    const { email, password, imapHost, imapPort } = data;

    if (localMode) {
      const { localRequest } = await import("./local-request.server");
      return localRequest("/imap/login", { email, password });
    }
    const backendUrl = getBackendUrl();
    console.log(`[verifyWebmailCredentials] Resolved backendUrl: ${backendUrl}`);
    if (backendUrl) {
      const apiUrl = backendUrl.endsWith("/") ? `${backendUrl}api/imap/login` : `${backendUrl}/api/imap/login`;
      console.log(`[verifyWebmailCredentials] Proxying login request to: ${apiUrl}`);
      try {
        const resData = await postBackend(apiUrl, data, "verifyWebmailCredentials");
        console.log(`[verifyWebmailCredentials] Proxy returned success:`, !!resData?.success);
        return {
          success: !!resData?.success,
          error: resData?.error,
          displayName: (resData?.displayName as string | null | undefined) ?? null,
        };
      } catch (err: any) {
        console.error("[verifyWebmailCredentials] Failed to verify credentials via backend proxy:", err);
        return { success: false, error: err.message || "Failed to connect to backend proxy." };
      }
    }


    // Extract Kerberos ID from email (e.g., abhas@cse.iitd.ac.in -> abhas)
    const username = email.split("@")[0];

    // Mock bypasses for error simulation accounts
    if (username === "error") {
      return { success: false, error: "Authentication failed" };
    }
    if (username === "offline") {
      return { success: false, error: "Connection to webmail timed out" };
    }

    // Admin Developer Bypass Account
    if (username === "admin" && password === "admin123") {
      return { success: true };
    }

    // Empty Test Account
    if (username === "newinbox" && password === "admin123") {
      return { success: true };
    }

    try {
      const success = await new Promise<boolean>((resolve, reject) => {
        const socket = tls.connect({
          host: imapHost,
          port: imapPort,
          rejectUnauthorized: false // Allow self-signed university certs typical of internal intranets
        });

        let authenticated = false;
        let buffer = "";
        let loginSent = false;
        let done = false;

        const finish = (result: boolean) => {
          if (done) return;
          done = true;
          authenticated = result;
          try {
            if (!socket.destroyed) {
              socket.write("a002 LOGOUT\r\n");
              socket.end();
            }
          } catch (_) {
            // Ignore write errors during cleanup
          }
        };

        socket.on("data", (chunk) => {
          if (done) return;
          buffer += chunk.toString();

          // IMAP servers greet with * OK on connection
          if (buffer.includes("* OK") && !loginSent) {
            loginSent = true;
            // Send LOGIN command: tag LOGIN "user" "password"
            socket.write(`a001 LOGIN "${username}" "${password}"\r\n`);
            buffer = ""; // clear buffer
          } else if (buffer.includes("a001 OK")) {
            finish(true);
          } else if (buffer.includes("a001 NO") || buffer.includes("a001 BAD")) {
            finish(false);
          }
        });

        socket.on("end", () => {
          resolve(authenticated);
        });

        socket.on("close", () => {
          resolve(authenticated);
        });

        socket.on("error", (err) => {
          if (!done) reject(err);
        });

        // Timeout connection after 5 seconds
        socket.setTimeout(5000);
        socket.on("timeout", () => {
          socket.destroy();
          if (!done) reject(new Error("Connection to college webmail server timed out."));
        });
      });

      return { success };
    } catch (error: any) {
      console.error("Webmail authentication check failed:", error);
      return { success: false, error: error.message || "Failed to connect to college webmail server." };
    }
  });

export const checkCalendarConnection = createServerFn({ method: "GET" })
  .handler(async () => {
    try {
      const fs = await import("fs");
      const path = await import("path");

      const tokenPath = path.join(process.cwd(), "mail-fetcher-backend", "token.json");

      if (fs.existsSync(tokenPath)) {
        const raw = fs.readFileSync(tokenPath, "utf-8");
        const data = JSON.parse(raw);
        // Look for the user's authenticated email account inside token.json (if stored)
        const email = data.account || "pushkaladlakha@gmail.com";
        return { connected: true, email };
      }
      return { connected: false };
    } catch (err) {
      console.error("Failed to check Google Calendar token.json:", err);
      return { connected: false };
    }
  });

interface FetchedEmail {
  id: string;
  uid: number;
  sender: string;
  senderEmail: string;
  subject: string;
  body: string;
  receivedAt: string;
}

type FetchResult =
  | {
      success: true;
      emails: FetchedEmail[];
      highestUid: number;
      totalInbox: number;
      displayName?: string | null;
      error?: string;
    }
  | { success: false; error: string };

export const fetchRealEmails = createServerFn({ method: "POST" })
  .inputValidator(z.object({
    email: z.string().email(),
    password: z.string().min(1),
    imapHost: z.string().default("mailstore.iitd.ac.in"),
    imapPort: z.number().default(993),
    mode: z.enum(["since_last", "latest_count"]).default("latest_count"),
    lastUid: z.number().optional(),   // highest UID already fetched
    count: z.number().min(1).max(500).default(15),
    skipCount: z.number().min(0).default(0),
  }))
  .handler(async ({ data }): Promise<FetchResult> => {
    const { email, password, imapHost, imapPort, mode, lastUid, count, skipCount } = data;

    const backendUrl = getBackendUrl();
    console.log(`[fetchRealEmails] Resolved backendUrl: ${backendUrl}`);
    if (backendUrl) {
      const apiUrl = backendUrl.endsWith("/") ? `${backendUrl}api/imap/fetch` : `${backendUrl}/api/imap/fetch`;
      console.log(`[fetchRealEmails] Proxying fetch request to: ${apiUrl}`);
      try {
        const resData = await postBackend(apiUrl, data, "fetchRealEmails");
        console.log(`[fetchRealEmails] Proxy returned success: ${!!resData?.success}, count: ${resData?.emails?.length || 0}`);
        return resData;
      } catch (err: any) {
        console.error("[fetchRealEmails] Failed to fetch emails via backend proxy:", err);
        return { success: false, error: err.message || "Failed to fetch emails via backend proxy." };
      }
    }
    const username = email.split("@")[0];

    // Mock bypasses for error simulation accounts
    if (username === "error") {
      return { success: false, error: "Authentication failed" };
    }
    if (username === "offline") {
      return { success: false, error: "Connection to webmail timed out" };
    }

    // Empty Test Account
    if (username === "newinbox" && password === "admin123") {
      return {
        success: true,
        emails: [],
        highestUid: 0,
        totalInbox: 0,
      };
    }

    // Admin Developer Bypass Account
    if (username === "admin" && password === "admin123") {
      const adminEmails = [
        {
          id: "live-1001",
          uid: 1001,
          sender: "Office of Academic Affairs",
          senderEmail: "academics@iitd.ac.in",
          subject: "Course Registration Guidelines Autumn 2026",
          body: "Dear Students,\n\nPlease note that the course registration portal will open on June 1st. Make sure to clear all your dues before registering.\n\nBest regards,\nOffice of Academic Affairs.",
          receivedAt: new Date().toISOString()
        },
        {
          id: "live-1002",
          uid: 1002,
          sender: "CSC Helpdesk",
          senderEmail: "csc_help@iitd.ac.in",
          subject: "Scheduled Network Maintenance this Sunday",
          body: "Hello All,\n\nThere will be a scheduled network maintenance on Sunday between 2:00 AM and 6:00 AM. Intranet and internet services may be briefly interrupted.\n\nThanks,\nCSC Team.",
          receivedAt: new Date(Date.now() - 3600000).toISOString()
        }
      ];

      // Filter based on lastUid if in since_last mode
      const filtered = lastUid
        ? adminEmails.filter((e) => e.uid > lastUid)
        : adminEmails;

      return {
        success: true,
        emails: filtered,
        highestUid: adminEmails.length > 0 ? Math.max(...adminEmails.map((e) => e.uid)) : 0,
        totalInbox: 2,
      };
    }

    try {
      const { ImapFlow } = await import("imapflow");
      const { simpleParser } = await import("mailparser");

      const client = new ImapFlow({
        host: imapHost,
        port: imapPort,
        secure: true,
        auth: {
          user: username,
          pass: password
        },
        logger: false
      });

      // Wrap connection in a 12-second timeout to prevent hanging on unreachable servers
      await Promise.race([
        client.connect(),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Connection to college webmail server timed out.")), 12000)
        )
      ]);

      const lock = await client.getMailboxLock("INBOX");
      const emailsList: FetchedEmail[] = [];
      let highestUid = lastUid || 0;

      try {
        const totalInbox = client.mailbox && client.mailbox.exists;
        if (totalInbox) {
          const incremental = mode === "since_last" && lastUid !== undefined && lastUid > 0;
          let range: string | number[] | false = false;
          if (incremental) {
            const sequenceNumbers = await client.search({ uid: `${lastUid + 1}:*` });
            if (sequenceNumbers && sequenceNumbers.length) range = sequenceNumbers;
          } else {
            const end = Math.max(0, totalInbox - (skipCount || 0));
            const limit = Math.min(count, end);
            if (limit > 0) range = `${Math.max(1, end - limit + 1)}:${end}`;
          }

          if (range) {
            for await (const msg of client.fetch(range, { source: true, envelope: true, uid: true })) {
              // An inclusive IMAP search can return the last UID again.
              if (incremental && msg.uid <= lastUid) continue;
              // imapflow types optional fetch fields independently of the query above.
              const parsed = await simpleParser(msg.source!);
              highestUid = Math.max(highestUid, msg.uid);
              if (!skipCount && lastUid && msg.uid <= lastUid) continue;

              emailsList.push({
                id: `live-${msg.uid}`,
                uid: msg.uid,
                sender: parsed.from?.text || msg.envelope!.from?.[0]?.name || "Unknown",
                senderEmail:
                  parsed.from?.value?.[0]?.address ||
                  msg.envelope!.from?.[0]?.address ||
                  "unknown@iitd.ac.in",
                subject: parsed.subject || "(No Subject)",
                body: parsed.text || parsed.html || "(No content preview)",
                receivedAt:
                  parsed.date?.toISOString() ||
                  msg.envelope!.date?.toISOString() ||
                  new Date().toISOString(),
              });
            }
          }
        }
      } finally {
        lock.release();
      }

      // After the INBOX work: this opens Sent/INBOX read-only and only peeks at headers.
      const { findDisplayName } = await import("@/lib/imap-identity.server");
      const displayName = await findDisplayName(client, email);

      await client.logout();

      // Sort descending (latest first)
      emailsList.sort((a, b) => b.uid - a.uid);

      return {
        success: true,
        emails: emailsList,
        highestUid,
        totalInbox: (client.mailbox && client.mailbox.exists) || 0,
        displayName,
      };
    } catch (err: any) {
      console.error("Failed to fetch real IMAP emails:", err);
      return { success: false, error: err.message || "Failed to fetch emails from webmail server." };
    }
  });

const lengthInput = z.union([z.literal(1), z.literal(2), z.literal(3)]).optional();

export const classifyAndSummarizeEmailFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({
    subject: z.string(),
    sender: z.string(),
    body: z.string(),
    receivedAt: z.string().optional(),
    summaryLength: lengthInput,
    summaryOnly: z.boolean().optional(),
  }))
  .handler(async ({ data }) => {
    const backendUrl = getBackendUrl();
    console.log(`[classifyAndSummarizeEmailFn] Resolved backendUrl: ${backendUrl}`);
    if (backendUrl) {
      const apiUrl = backendUrl.endsWith("/") ? `${backendUrl}api/classify` : `${backendUrl}/api/classify`;
      console.log(`[classifyAndSummarizeEmailFn] Proxying single classify to: ${apiUrl}`);
      try {
        const payload = { emails: [{ id: "single-1", ...data }] };
        const resData = await postBackend(apiUrl, payload, "classifyAndSummarizeEmailFn");
        if (resData && resData.success && resData.results && resData.results.length > 0) {
          return { success: true, ...resData.results[0] };
        }
        throw new Error("Invalid response format from remote API");
      } catch (err: any) {
        console.error("[classifyAndSummarizeEmailFn] Failed to run remote API call for single email:", err);
        return { success: false, error: err.message };
      }
    }

    // 2. Otherwise fall back to local subprocess (local dev)
    try {
      const { runClassifier } = await import("./classifier.server");
      const { receivedAt, ...email } = data;
      return { success: true, ...runClassifier({ ...email, received_at: receivedAt }) };
    } catch (err: any) {
      console.error("Failed to run classify_and_summarize.py subprocess:", err);
      return { success: false, error: err.message };
    }
  });

export const classifyAndSummarizeEmailsBatchFn = createServerFn({ method: "POST" })
  .inputValidator(z.object({
    emails: z.array(z.object({
      id: z.string(),
      subject: z.string(),
      sender: z.string(),
      body: z.string(),
      // ISO 8601. The model resolves relative dates ("this Friday") against it.
      receivedAt: z.string().optional(),
      summaryLength: lengthInput,
    })),
  }))
  .handler(async ({ data }) => {
    const backendUrl = getBackendUrl();
    console.log(`[classifyAndSummarizeEmailsBatchFn] Resolved backendUrl: ${backendUrl}`);
    if (backendUrl) {
      const apiUrl = backendUrl.endsWith("/") ? `${backendUrl}api/classify` : `${backendUrl}/api/classify`;
      console.log(`[classifyAndSummarizeEmailsBatchFn] Proxying batch classify to: ${apiUrl}`);
      try {
        return await postBackend(apiUrl, data, "classifyAndSummarizeEmailsBatchFn");
      } catch (err: any) {
        console.error("[classifyAndSummarizeEmailsBatchFn] Failed to run remote API call for batch emails:", err);
        return { success: false, error: err.message };
      }
    }

    // 2. Otherwise fall back to local subprocess (local dev)
    try {
      const { runClassifier } = await import("./classifier.server");
      const emails = data.emails.map(({ receivedAt, ...email }) => ({
        ...email,
        received_at: receivedAt,
      }));
      return runClassifier({ emails }, 10 * 1024 * 1024);
    } catch (err: any) {
      console.error("Failed to run batch classify_and_summarize.py subprocess:", err);
      return { success: false, error: err.message };
    }
  });

