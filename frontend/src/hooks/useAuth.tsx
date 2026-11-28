import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from "firebase/auth";
import {
  collection,
  doc,
  onSnapshot,
  setDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  getDoc,
} from "firebase/firestore";
import { auth, db, firebaseConfigured } from "@/lib/firebase";
import { sampleMail as defaultEmails } from "@/lib/triage";
import type { EmailKind, Email, EmailCategory, ExtractedDate } from "@/lib/mock-data";
import {
  cleanEmailBody,
  classifyEmail,
  summarizeDemoEmail,
  fetchMailbox,
} from "@/lib/email-service";
import { summaryLength, type SummaryLength } from "@/lib/summary-length";
import { localMode } from "@/lib/local-mode";
import type { ModelStatus } from "@/lib/api/local.functions";
import { LocalAuthProvider } from "./LocalAuthProvider";
import { toast } from "sonner";
import { applyDark, hasStoredTheme, readStoredDark } from "@/lib/theme";
import {
  fetchRealEmails,
  classifyAndSummarizeEmailsBatchFn,
} from "@/lib/api/webmail.functions";

// Mock email ID patterns that should be auto-cleaned from real user databases
const MOCK_EMAIL_ID_PATTERN = /^(e\d+|incoming-\d+)$/;

export interface UserPreferences {
  summaryLength: number; // 1: Short, 2: Medium, 3: Detailed
  notifyImportant: boolean;
  notifyDigest: boolean;
  autoSyncCalendar: boolean;
  calendarConnected?: boolean;
  calendarEmail?: string;
  googleCalendarApiKey?: string;
  googleCalendarId?: string;
  darkMode?: boolean;
  displayName?: string;
}

export type SyncStatusType =
  | "idle"
  | "connecting"
  | "fetching"
  | "classifying"
  | "summarizing"
  | "complete"
  | "error";
export type SyncMode = "since_last" | "latest_count";

export interface AuthContextType {
  local?: {
    model: ModelStatus;
    requestLocalSummary: (id: string, length: SummaryLength, retry?: boolean) => Promise<void>;
  };
  user: { email: string | null; uid: string } | null;
  loading: boolean;
  emails: Email[];
  preferences: UserPreferences;
  firebaseConfigured: boolean;
  isDemoMode: boolean;
  syncStatus: SyncStatusType;
  syncProgress: { total: number; processed: number };
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<void>;
  logOut: () => Promise<void>;
  enterDemoMode: () => Promise<void>;
  syncMail: (mode?: SyncMode, count?: number, skipCount?: number) => Promise<void>;
  lastFetchedUid: number;
  updateEmailCategory: (emailId: string, category: EmailCategory) => Promise<void>;
  updateEmailReadStatus: (emailId: string, unread: boolean) => Promise<void>;
  deleteEmail: (emailId: string) => Promise<void>;
  deleteAllEmails: () => Promise<void>;
  recoverAllDeletedEmails: () => Promise<void>;
  connectGoogleCalendar: (apiKey: string, calendarId: string) => Promise<void>;
  disconnectGoogleCalendar: () => Promise<void>;
  cacheSummary: (id: string, length: SummaryLength, summary: string) => Promise<void>;
  savePreferences: (prefs: Partial<UserPreferences>) => Promise<void>;
  resetEmailSync: () => Promise<void>;
  /** Current theme; the source of truth is localStorage + the `.dark` class on <html>. */
  darkMode: boolean;
  setDarkMode: (dark: boolean) => void;
  /** Name for the profile menu: the name typed in Settings, else the one found over IMAP, else the email prefix. */
  profileName: string;
  /** Store a real name found over IMAP for this mailbox. Empty values are ignored. */
  rememberDisplayName: (email: string, name?: string | null) => void;
}

const nameKey = (email: string) => `mm_imap_name_${email.trim().toLowerCase()}`;

const AuthContext = createContext<AuthContextType | null>(null);

const DEFAULT_PREFS: UserPreferences = {
  summaryLength: 2,
  notifyImportant: true,
  notifyDigest: false,
  autoSyncCalendar: true,
  calendarConnected: false,
  calendarEmail: "",
  googleCalendarApiKey: "",
  googleCalendarId: "",
  darkMode: true,
  displayName: "",
};

// Every preference key the app reads. `satisfies` keeps this in step with UserPreferences;
// knownPrefs() uses it to drop keys an older version stored, such as a retired API key field.
const PREF_KEYS = new Set(
  Object.keys({
    summaryLength: true,
    notifyImportant: true,
    notifyDigest: true,
    autoSyncCalendar: true,
    calendarConnected: true,
    calendarEmail: true,
    googleCalendarApiKey: true,
    googleCalendarId: true,
    darkMode: true,
    displayName: true,
  } satisfies Record<keyof UserPreferences, true>),
);

function knownPrefs(raw: Record<string, unknown>): UserPreferences {
  return Object.fromEntries(
    Object.entries(raw).filter(([key]) => PREF_KEYS.has(key)),
  ) as unknown as UserPreferences;
}

/** Parses preferences from localStorage, rewriting the entry if it held retired keys. */
function readStoredPrefs(storageKey: string, raw: string): UserPreferences {
  const parsed = JSON.parse(raw) as Record<string, unknown>;
  const prefs = knownPrefs(parsed);
  if (Object.keys(prefs).length !== Object.keys(parsed).length) {
    localStorage.setItem(storageKey, JSON.stringify(prefs));
  }
  return prefs;
}

const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * Backend dates to ExtractedDate. The self-hosted model returns date-only deadlines
 * (YYYY-MM-DD): those become the end of that day in the reader's timezone, flagged
 * allDay so screens show no clock time. Fields are omitted, not undefined, for Firestore.
 */
function toExtractedDates(raw: unknown): ExtractedDate[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((d): ExtractedDate[] => {
    if (!d || typeof d.date !== "string") return [];
    const label = typeof d.label === "string" && d.label ? d.label : "Deadline";
    const location = typeof d.location === "string" && d.location ? { location: d.location } : {};
    const day = DATE_ONLY.exec(d.date);
    if (!day) return [{ date: d.date, label, ...location }];
    const due = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 23, 59);
    return [{ date: due.toISOString(), label, ...location, allDay: true }];
  });
}

/** action_required is a boolean from the self-hosted model; older results sent a sentence. */
function actionFields(value: unknown): Pick<Email, "actions" | "actionRequired"> {
  if (typeof value === "boolean") return { actionRequired: value };
  if (typeof value === "string" && value.trim()) return { actions: [value.trim()] };
  return {};
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  return localMode ? (
    <LocalAuthProvider context={AuthContext} defaults={DEFAULT_PREFS}>{children}</LocalAuthProvider>
  ) : <HostedAuthProvider>{children}</HostedAuthProvider>;
}

function HostedAuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<{ email: string | null; uid: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [emails, setEmails] = useState<Email[]>([]);
  const [preferences, setPreferences] = useState<UserPreferences>(DEFAULT_PREFS);
  const [isDemoMode, setIsDemoMode] = useState(false);

  // Sync state tracking
  const [syncStatus, setSyncStatus] = useState<SyncStatusType>("idle");
  const [syncProgress, setSyncProgress] = useState({ total: 0, processed: 0 });
  const [lastFetchedUid, setLastFetchedUid] = useState(0);

  // Theme lives outside preferences, so loading or clearing preferences can never undo it.
  // The <head> script in __root.tsx has already applied it before paint; this syncs React state.
  const [darkMode, setDarkState] = useState(true);
  useEffect(() => setDarkState(readStoredDark()), []);
  const setDarkMode = (dark: boolean) => {
    applyDark(dark);
    setDarkState(dark);
  };
  // An account preference only applies on a device that has never chosen a theme.
  useEffect(() => {
    if (
      preferences !== DEFAULT_PREFS &&
      typeof preferences.darkMode === "boolean" &&
      !hasStoredTheme()
    ) {
      setDarkMode(preferences.darkMode);
    }
  }, [preferences]);

  // Real name detected over IMAP, kept per mailbox address.
  const [detectedName, setDetectedName] = useState<string | null>(null);
  useEffect(() => {
    try {
      setDetectedName(user?.email ? localStorage.getItem(nameKey(user.email)) : null);
    } catch {
      setDetectedName(null);
    }
  }, [user?.email]);
  const rememberDisplayName = (email: string, name?: string | null) => {
    const clean = name?.trim();
    if (!email || !clean || clean.toLowerCase() === email.split("@")[0].toLowerCase()) return;
    try {
      localStorage.setItem(nameKey(email), clean);
    } catch {
      // Not persisted this time; still shown for this session below.
    }
    if (user?.email && user.email.toLowerCase() === email.toLowerCase()) setDetectedName(clean);
  };
  const prefix = user?.email ? user.email.split("@")[0] : "Student";
  const profileName =
    preferences.displayName?.trim() ||
    detectedName ||
    prefix.charAt(0).toUpperCase() + prefix.slice(1);

  // Initialize and check local storage sessions (offline fallback)
  useEffect(() => {
    try {
      const isDemo = sessionStorage.getItem("mm_is_demo") === "true";
      if (isDemo) {
        setIsDemoMode(true);
        setUser({ email: "demo.student@iit.ac.in", uid: "demo_user" });
        const localEmails = localStorage.getItem("mm_emails_demo_user");
        if (localEmails) {
          setEmails(JSON.parse(localEmails));
        } else {
          localStorage.setItem("mm_emails_demo_user", JSON.stringify(defaultEmails));
          setEmails(defaultEmails);
        }
        const localPrefs = localStorage.getItem("mm_prefs_demo_user");
        if (localPrefs) {
          setPreferences(readStoredPrefs("mm_prefs_demo_user", localPrefs));
        } else {
          setPreferences(DEFAULT_PREFS);
        }
        setLoading(false);
        return;
      }

      // Check standard offline fallback OR mock bypass accounts (starts with uid_)
      const storedUser = sessionStorage.getItem("mm_user");
      const storedUid = sessionStorage.getItem("mm_uid");
      const isMockBypassUid = storedUid?.startsWith("uid_");

      if (!firebaseConfigured || isMockBypassUid) {
        if (storedUser && storedUid) {
          setUser({ email: storedUser, uid: storedUid });
          const localEmails = localStorage.getItem(`mm_emails_${storedUid}`);
          if (localEmails) {
            const parsed: Email[] = JSON.parse(localEmails);
            // Auto-clean mock emails from localStorage
            const cleaned = parsed.filter((e) => !MOCK_EMAIL_ID_PATTERN.test(e.id));
            if (cleaned.length !== parsed.length) {
              localStorage.setItem(`mm_emails_${storedUid}`, JSON.stringify(cleaned));
            }
            setEmails(cleaned);
          } else {
            localStorage.setItem(`mm_emails_${storedUid}`, JSON.stringify([]));
            setEmails([]);
          }
          const localPrefs = localStorage.getItem(`mm_prefs_${storedUid}`);
          if (localPrefs) {
            setPreferences(readStoredPrefs(`mm_prefs_${storedUid}`, localPrefs));
          } else {
            localStorage.setItem(`mm_prefs_${storedUid}`, JSON.stringify(DEFAULT_PREFS));
            setPreferences(DEFAULT_PREFS);
          }
        }
        setLoading(false);
        return;
      }
    } catch (err) {
      console.error("Session restoration failed:", err);
      setLoading(false);
      return;
    }

    // Real Firebase listener
    if (!auth) return;
    const unsubscribe = onAuthStateChanged(auth, async (firebaseUser) => {
      // Prioritize active demo sessions
      if (sessionStorage.getItem("mm_is_demo") === "true") {
        setLoading(false);
        return;
      }

      // Prioritize bypass mock sessions
      const storedUid = sessionStorage.getItem("mm_uid");
      if (storedUid?.startsWith("uid_")) {
        setLoading(false);
        return;
      }

      if (firebaseUser) {
        setUser({ email: firebaseUser.email, uid: firebaseUser.uid });
        setIsDemoMode(false);
      } else {
        setUser(null);
        setEmails([]);
        setPreferences(DEFAULT_PREFS);
        setIsDemoMode(false);
        setLoading(false);
      }
    });

    return () => unsubscribe();
  }, []);

  // Sync real-time Firestore database when a real Firebase user logs in
  useEffect(() => {
    if (isDemoMode) return; // Skip Firestore syncing in demo mode
    if (!firebaseConfigured || !user || !db || user.uid.startsWith("uid_")) return;

    setLoading(true);
    const emailsRef = collection(db, "users", user.uid, "emails");
    const settingsRef = doc(db, "users", user.uid, "settings", "preferences");

    // Listen to real-time emails collection
    const unsubscribeEmails = onSnapshot(
      emailsRef,
      async (snapshot) => {
        if (snapshot.empty) {
          // New account: start with a clean, empty inbox!
          setEmails([]);
        } else {
          const list: Email[] = [];
          const mockIdsToDelete: string[] = [];
          snapshot.forEach((d) => {
            const data = d.data() as Email;
            // Auto-clean any leftover pre-seeded mock emails
            if (MOCK_EMAIL_ID_PATTERN.test(data.id)) {
              mockIdsToDelete.push(data.id);
            } else {
              list.push(data);
            }
          });
          // Background cleanup: delete mock emails from Firestore
          if (mockIdsToDelete.length > 0 && db) {
            const cleanBatch = writeBatch(db);
            mockIdsToDelete.forEach((id) => {
              cleanBatch.delete(doc(db!, "users", user.uid, "emails", id));
            });
            cleanBatch
              .commit()
              .catch((err) => console.error("Failed to clean mock emails from Firestore:", err));
          }
          // Sort items by date received descending
          list.sort((a, b) => +new Date(b.receivedAt) - +new Date(a.receivedAt));
          setEmails(list);
        }
        setLoading(false);
      },
      (err) => {
        console.error("Firestore emails snapshot error:", err);
        setLoading(false);
      },
    );

    // Listen to real-time settings doc
    const unsubscribeSettings = onSnapshot(
      settingsRef,
      (docSnap) => {
        if (docSnap.exists()) {
          setPreferences(knownPrefs(docSnap.data()));
        } else {
          // Seed default preferences in Firestore
          setDoc(settingsRef, DEFAULT_PREFS).catch((err) =>
            console.error("Failed to seed default settings:", err),
          );
        }
      },
      (err) => {
        console.error("Firestore settings snapshot error:", err);
      },
    );

    return () => {
      unsubscribeEmails();
      unsubscribeSettings();
    };
  }, [user, isDemoMode]);

  // Synchronize Google Calendar connection state from saved preferences
  useEffect(() => {
    if (!user || isDemoMode) return;
    // Calendar connection state is driven by the saved API key in preferences
    // No server-side check needed — user inputs their key directly via Settings
  }, [user, isDemoMode]);

  // Auth Operations
  const enterDemoMode = async () => {
    try {
      sessionStorage.setItem("mm_is_demo", "true");
      sessionStorage.setItem("mm_user", "demo.student@iit.ac.in");
      sessionStorage.setItem("mm_uid", "demo_user");

      setIsDemoMode(true);
      setUser({ email: "demo.student@iit.ac.in", uid: "demo_user" });

      const localEmails = localStorage.getItem("mm_emails_demo_user");
      if (localEmails) {
        setEmails(JSON.parse(localEmails));
      } else {
        localStorage.setItem("mm_emails_demo_user", JSON.stringify(defaultEmails));
        setEmails(defaultEmails);
      }

      const localPrefs = localStorage.getItem("mm_prefs_demo_user");
      if (localPrefs) {
        setPreferences(readStoredPrefs("mm_prefs_demo_user", localPrefs));
      } else {
        localStorage.setItem("mm_prefs_demo_user", JSON.stringify(DEFAULT_PREFS));
        setPreferences(DEFAULT_PREFS);
      }
    } catch (err) {
      console.error("Failed to enter demo mode:", err);
    }
  };

  const triggerLocalFallback = (email: string) => {
    const dummyUid = `uid_${email.replace(/[^a-zA-Z0-9]/g, "")}`;
    sessionStorage.setItem("mm_session", `sess_${crypto.randomUUID()}`);
    sessionStorage.setItem("mm_user", email);
    sessionStorage.setItem("mm_uid", dummyUid);
    setUser({ email, uid: dummyUid });

    const localEmails = localStorage.getItem(`mm_emails_${dummyUid}`);
    if (localEmails) {
      const parsed: Email[] = JSON.parse(localEmails);
      const cleaned = parsed.filter((e) => !MOCK_EMAIL_ID_PATTERN.test(e.id));
      if (cleaned.length !== parsed.length) {
        localStorage.setItem(`mm_emails_${dummyUid}`, JSON.stringify(cleaned));
      }
      setEmails(cleaned);
    } else {
      localStorage.setItem(`mm_emails_${dummyUid}`, JSON.stringify([]));
      setEmails([]);
    }

    const localPrefs = localStorage.getItem(`mm_prefs_${dummyUid}`);
    if (localPrefs) {
      setPreferences(readStoredPrefs(`mm_prefs_${dummyUid}`, localPrefs));
    } else {
      localStorage.setItem(`mm_prefs_${dummyUid}`, JSON.stringify(DEFAULT_PREFS));
      setPreferences(DEFAULT_PREFS);
    }
  };

  const signIn = async (email: string, password: string) => {
    // Exit demo mode cleanly if signing in
    sessionStorage.removeItem("mm_is_demo");
    setIsDemoMode(false);

    const username = email.split("@")[0];
    const isMockBypass = username === "admin" || username === "newinbox";

    if (!firebaseConfigured || isMockBypass) {
      triggerLocalFallback(email);
      return;
    }

    try {
      if (!auth) throw new Error("Firebase Auth is uninitialized");
      await signInWithEmailAndPassword(auth, email, password);
    } catch (error: any) {
      // Fallback if email/password is disabled or user not found
      if (error.code === "auth/user-not-found" || error.code === "auth/invalid-credential") {
        throw error; // Let signUp handle creation
      }
      console.warn("Firebase Auth signin failed. Falling back to local offline session.", error);
      triggerLocalFallback(email);
    }
  };

  const signUp = async (email: string, password: string) => {
    sessionStorage.removeItem("mm_is_demo");
    setIsDemoMode(false);

    const username = email.split("@")[0];
    const isMockBypass = username === "admin" || username === "newinbox";

    if (!firebaseConfigured || isMockBypass) {
      triggerLocalFallback(email);
      return;
    }

    try {
      if (!auth) throw new Error("Firebase Auth is uninitialized");
      await createUserWithEmailAndPassword(auth, email, password);
    } catch (error: any) {
      console.warn("Firebase Auth signup failed. Falling back to local offline session.", error);
      triggerLocalFallback(email);
    }
  };

  const logOut = async () => {
    try {
      sessionStorage.removeItem("mm_session");
      sessionStorage.removeItem("mm_user");
      sessionStorage.removeItem("mm_uid");
      sessionStorage.removeItem("mm_is_demo");
      sessionStorage.removeItem("mm_checkpoint_demo_user");
      setIsDemoMode(false);
      setUser(null);
      setEmails([]);
      setPreferences(DEFAULT_PREFS);

      if (firebaseConfigured && auth) {
        await signOut(auth);
      }
    } catch (err) {
      console.error("Failed to sign out cleanly:", err);
    }
  };

  // Sync Mailbox Pipeline (incremental sync)
  const syncMail = async (
    mode: SyncMode = "since_last",
    count: number = 15,
    skipCount: number = 0,
  ) => {
    if (!user) return;
    if (syncStatus !== "idle") return;

    setSyncStatus("connecting");
    setSyncProgress({ total: 0, processed: 0 });

    try {
      // ── DEMO MODE: Use mock fetchMailbox pipeline ──
      if (isDemoMode) {
        let lastCheckpoint = 0;
        const stored = sessionStorage.getItem("mm_checkpoint_demo_user");
        lastCheckpoint = stored ? parseInt(stored, 10) : 0;

        setSyncStatus("fetching");
        const newRawEmails = await fetchMailbox(user.uid, lastCheckpoint);

        if (newRawEmails.length === 0) {
          setSyncStatus("complete");
          toast.info("Sync complete. No new emails found.");
          setTimeout(() => setSyncStatus("idle"), 2000);
          return;
        }

        setSyncProgress({ total: newRawEmails.length, processed: 0 });
        const processedEmails: Email[] = [];
        let importantCount = 0;
        let lowPriorityCount = 0;

        for (let i = 0; i < newRawEmails.length; i++) {
          const item = newRawEmails[i];
          setSyncStatus("classifying");
          const category = classifyEmail(item.subject, item.body);
          if (category === "important") importantCount++;
          else lowPriorityCount++;

          setSyncStatus("summarizing");
          await new Promise((r) => setTimeout(r, 250));
          const cleanedBody = cleanEmailBody(item.body);
          const aiTriage = summarizeDemoEmail(item.subject, item.sender, cleanedBody, category);

          processedEmails.push({
            id: item.id,
            sender: item.sender,
            senderEmail: item.senderEmail,
            subject: item.subject,
            bodySnippet: item.body,
            receivedAt: item.receivedAt,
            category,
            kind: aiTriage.kind,
            summary: aiTriage.summary,
            extractedDates: aiTriage.extractedDates,
            tags: aiTriage.tags,
            unread: true,
            priorityScore: aiTriage.priorityScore,
          });
          setSyncProgress((prev) => ({ ...prev, processed: i + 1 }));
        }

        const mergedList = [...processedEmails, ...emails];
        mergedList.sort((a, b) => +new Date(b.receivedAt) - +new Date(a.receivedAt));
        setEmails(mergedList);
        const newCheckpointTime = +new Date();
        localStorage.setItem("mm_emails_demo_user", JSON.stringify(mergedList));
        sessionStorage.setItem("mm_checkpoint_demo_user", String(newCheckpointTime));

        setSyncStatus("complete");
        toast.success("Sync complete", {
          description: `${newRawEmails.length} demo email${newRawEmails.length === 1 ? "" : "s"} triaged (${importantCount} important, ${lowPriorityCount} low-priority).`,
        });
        setTimeout(() => setSyncStatus("idle"), 2500);
        return;
      }

      // ── REAL USER: live IMAP fetch, then Stage 1 + Stage 2 on the backend ──
      const cachedPassword = sessionStorage.getItem("mm_password");
      if (!cachedPassword) {
        setSyncStatus("error");
        toast.error("Session expired", {
          description: "Please log out and reconnect your webmail credentials to sync.",
        });
        setTimeout(() => setSyncStatus("idle"), 3000);
        return;
      }

      // Load lastFetchedUid from storage if not already set
      // Reset UID tracker to 0 if the local inbox is empty to allow clean re-sync recoveries
      let currentLastUid = lastFetchedUid;
      if (emails.length === 0) {
        currentLastUid = 0;
        setLastFetchedUid(0);
        if (!firebaseConfigured || user.uid.startsWith("uid_")) {
          localStorage.removeItem(`mm_lastuid_${user.uid}`);
        } else if (db) {
          setDoc(doc(db, "users", user.uid, "settings", "lastuid"), { uid: 0 }).catch(() => {});
        }
      } else if (currentLastUid === 0) {
        if (!firebaseConfigured || user.uid.startsWith("uid_")) {
          const storedUid = localStorage.getItem(`mm_lastuid_${user.uid}`);
          if (storedUid) currentLastUid = parseInt(storedUid, 10) || 0;
        } else if (db) {
          try {
            const uidDoc = await getDoc(doc(db, "users", user.uid, "settings", "lastuid"));
            if (uidDoc.exists()) currentLastUid = uidDoc.data().uid || 0;
          } catch (_) {}
        }
        if (currentLastUid > 0) setLastFetchedUid(currentLastUid);
      }

      setSyncStatus("fetching");
      const result = await fetchRealEmails({
        data: {
          email: user.email!,
          password: cachedPassword,
          mode,
          lastUid: currentLastUid > 0 ? currentLastUid : undefined,
          count: currentLastUid === 0 && mode === "since_last" ? 100 : count,
          skipCount,
        },
      });

      if (!result.success || !result.emails) {
        setSyncStatus("error");
        toast.error("Sync failed", {
          description: result.error || "Unable to fetch emails from your webmail server.",
        });
        setTimeout(() => setSyncStatus("idle"), 3000);
        return;
      }

      const liveEmails = result.emails;
      const serverHighestUid = (result as any).highestUid || 0;
      rememberDisplayName(user.email!, (result as { displayName?: string | null }).displayName);

      if (liveEmails.length === 0) {
        // Still update the UID tracker even if no new emails
        if (serverHighestUid > currentLastUid) {
          setLastFetchedUid(serverHighestUid);
          if (!firebaseConfigured || user.uid.startsWith("uid_")) {
            localStorage.setItem(`mm_lastuid_${user.uid}`, String(serverHighestUid));
          } else if (db) {
            setDoc(doc(db, "users", user.uid, "settings", "lastuid"), {
              uid: serverHighestUid,
            }).catch(() => {});
          }
        }
        setSyncStatus("complete");
        toast.info("Sync complete. No new emails found.");
        setTimeout(() => setSyncStatus("idle"), 2000);
        return;
      }

      const existingIds = new Set(emails.map((e) => e.id));
      const newLiveEmails = liveEmails.filter((item) => !existingIds.has(item.id));
      let importantCount = 0;
      let lowPriorityCount = 0;
      let totalProcessed = 0;

      if (newLiveEmails.length > 0) {
        setSyncStatus("classifying");
        setSyncProgress({ total: newLiveEmails.length, processed: 0 });

        // Process in chunks of 5 to show real-time dashboard updates without bottlenecking
        const chunkSize = 5;

        for (let offset = 0; offset < newLiveEmails.length; offset += chunkSize) {
          const chunk = newLiveEmails.slice(offset, offset + chunkSize);
          const chunkProcessedEmails: Email[] = [];

          try {
            const batchInput = chunk.map((item) => ({
              id: item.id,
              subject: item.subject,
              sender: item.sender,
              body: item.body,
              receivedAt: item.receivedAt,
              summaryLength: summaryLength(preferences.summaryLength),
            }));

            const batchResult = await classifyAndSummarizeEmailsBatchFn({
              data: { emails: batchInput },
            });

            if (batchResult.success && batchResult.results) {
              const resultsMap = new Map<string, any>();
              batchResult.results.forEach((res: any) => {
                if (res && res.id) {
                  resultsMap.set(res.id, res);
                }
              });

              for (let i = 0; i < chunk.length; i++) {
                const item = chunk[i];
                const aiResult = resultsMap.get(item.id);

                let category: EmailCategory = "low_priority";
                let summary = "";
                let kind: EmailKind = "academic";
                let priorityScore = 25;
                let extractedDates: ExtractedDate[] = [];
                let tags: string[] = ["Live Inbox"];
                let mlPrediction = "Unknown";
                let mlConfidence = undefined;
                let mlModelLoaded = false;

                if (aiResult) {
                  category = aiResult.category as EmailCategory;
                  summary = aiResult.summary || "";
                  kind = aiResult.kind as EmailKind;
                  priorityScore = aiResult.priorityScore || 25;
                  extractedDates = toExtractedDates(aiResult.extracted_dates);
                  tags = aiResult.tags || ["Live Inbox"];
                  mlPrediction = aiResult.ml_prediction || "Unknown";
                  mlConfidence =
                    aiResult.ml_confidence !== undefined ? aiResult.ml_confidence : undefined;
                  mlModelLoaded = !!aiResult.ml_model_loaded;
                } else {
                  category = classifyEmail(item.subject, item.body);
                  const bodyText = (item.body || "").replace(/<[^>]*>/g, "").trim();
                  summary =
                    bodyText.length > 180
                      ? bodyText.substring(0, 180) + "..."
                      : bodyText || "(No content preview)";
                  kind = "academic";
                  priorityScore = category === "important" ? 75 : 25;
                  extractedDates = [];
                  tags = ["Fallback Keyword"];
                }

                if (category === "important") importantCount++;
                else lowPriorityCount++;

                const completeEmail: Email = {
                  id: item.id,
                  sender: item.sender,
                  senderEmail: item.senderEmail,
                  subject: item.subject,
                  bodySnippet: item.body,
                  receivedAt: item.receivedAt,
                  category,
                  kind,
                  summary,
                  ...(aiResult?.summaryLength ? { summaryLength: aiResult.summaryLength } : {}),
                  extractedDates,
                  tags,
                  unread: true,
                  priorityScore,
                  mlPrediction,
                  mlConfidence,
                  mlModelLoaded,
                  ...(aiResult?.trace ? { trace: aiResult.trace } : {}),
                  ...actionFields(aiResult?.action_required),
                };

                chunkProcessedEmails.push(completeEmail);
              }
            } else {
              throw new Error(batchResult.error || "Batch subprocess returned failure status");
            }
          } catch (err) {
            console.warn("Chunk processing failed, using keyword fallbacks:", err);
            for (let i = 0; i < chunk.length; i++) {
              const item = chunk[i];
              const category = classifyEmail(item.subject, item.body);
              const bodyText = (item.body || "").replace(/<[^>]*>/g, "").trim();
              const summary =
                bodyText.length > 180
                  ? bodyText.substring(0, 180) + "..."
                  : bodyText || "(No content preview)";

              if (category === "important") importantCount++;
              else lowPriorityCount++;

              const completeEmail: Email = {
                id: item.id,
                sender: item.sender,
                senderEmail: item.senderEmail,
                subject: item.subject,
                bodySnippet: item.body,
                receivedAt: item.receivedAt,
                category,
                kind: "academic",
                summary,
                extractedDates: [],
                tags: ["Fallback Keyword"],
                unread: true,
                priorityScore: category === "important" ? 75 : 25,
              };

              chunkProcessedEmails.push(completeEmail);
            }
          }

          // Merge chunk results into the active state immediately so they display live!
          setEmails((prevEmails) => {
            const merged = [...chunkProcessedEmails, ...prevEmails];
            merged.sort((a, b) => +new Date(b.receivedAt) - +new Date(a.receivedAt));

            // Persist locally for immediate safety
            if (!firebaseConfigured || user.uid.startsWith("uid_")) {
              localStorage.setItem(`mm_emails_${user.uid}`, JSON.stringify(merged));
            }
            return merged;
          });

          // Also save this chunk directly to cloud Firestore if enabled!
          if (firebaseConfigured && !user.uid.startsWith("uid_") && db) {
            try {
              const batch = writeBatch(db);
              chunkProcessedEmails.forEach((email) => {
                const emailDoc = doc(db!, "users", user.uid, "emails", email.id);
                batch.set(emailDoc, email);
              });
              await batch.commit();
            } catch (fsErr) {
              console.error("Failed to commit chunk to Firestore:", fsErr);
            }
          }

          totalProcessed += chunk.length;
          setSyncProgress((prev) => ({ ...prev, processed: totalProcessed }));
        }

        // Save last fetched checkpoints
        const newCheckpointTime = +new Date();
        if (!firebaseConfigured || user.uid.startsWith("uid_")) {
          localStorage.setItem(`mm_checkpoint_${user.uid}`, String(newCheckpointTime));
        } else if (db) {
          const checkpointDoc = doc(db!, "users", user.uid, "settings", "checkpoint");
          setDoc(checkpointDoc, { timestamp: newCheckpointTime }).catch(() => {});
        }
      }

      // Save the highest UID for next sync
      if (serverHighestUid > currentLastUid) {
        setLastFetchedUid(serverHighestUid);
        if (!firebaseConfigured || user.uid.startsWith("uid_")) {
          localStorage.setItem(`mm_lastuid_${user.uid}`, String(serverHighestUid));
        } else if (db) {
          setDoc(doc(db, "users", user.uid, "settings", "lastuid"), {
            uid: serverHighestUid,
          }).catch(() => {});
        }
      }

      if (totalProcessed === 0) {
        setSyncStatus("complete");
        toast.info("Sync complete. No new emails found.");
        setTimeout(() => setSyncStatus("idle"), 2000);
        return;
      }

      setSyncStatus("complete");
      toast.success("Sync complete", {
        description: `${totalProcessed} live email${totalProcessed === 1 ? "" : "s"} fetched (${importantCount} important, ${lowPriorityCount} low-priority).`,
      });

      setTimeout(() => setSyncStatus("idle"), 2500);
    } catch (err) {
      console.error("Sync pipeline failed:", err);
      setSyncStatus("error");
      toast.error("Sync failed", {
        description: "Unable to sync mailbox. Please try again later.",
      });
      setTimeout(() => setSyncStatus("idle"), 3000);
    }
  };

  // Data Operations
  const updateEmailCategory = async (emailId: string, category: EmailCategory) => {
    if (!user) return;

    const updated = emails.map((e) => (e.id === emailId ? { ...e, category } : e));
    setEmails(updated);

    if (isDemoMode) {
      localStorage.setItem(`mm_emails_demo_user`, JSON.stringify(updated));
      return;
    }

    if (!firebaseConfigured || user.uid.startsWith("uid_")) {
      localStorage.setItem(`mm_emails_${user.uid}`, JSON.stringify(updated));
      return;
    }

    if (!db) return;
    const emailRef = doc(db, "users", user.uid, "emails", emailId);
    await updateDoc(emailRef, { category });
  };

  const updateEmailReadStatus = async (emailId: string, unread: boolean) => {
    if (!user) return;

    const updated = emails.map((e) => (e.id === emailId ? { ...e, unread } : e));
    setEmails(updated);

    if (isDemoMode) {
      localStorage.setItem(`mm_emails_demo_user`, JSON.stringify(updated));
      return;
    }

    if (!firebaseConfigured || user.uid.startsWith("uid_")) {
      localStorage.setItem(`mm_emails_${user.uid}`, JSON.stringify(updated));
      return;
    }

    if (!db) return;
    const emailRef = doc(db, "users", user.uid, "emails", emailId);
    await updateDoc(emailRef, { unread });
  };

  const deleteEmail = async (emailId: string) => {
    if (!user) return;

    const targetEmail = emails.find((e) => e.id === emailId);
    const isAlreadySoftDeleted = targetEmail?.deleted === true;

    let updated: Email[];
    if (isAlreadySoftDeleted) {
      // 1. Permanent Delete: Remove completely from local state
      updated = emails.filter((e) => e.id !== emailId);
    } else {
      // 2. Soft Delete: Flag as deleted
      updated = emails.map((e) => (e.id === emailId ? { ...e, deleted: true } : e));
    }
    setEmails(updated);

    if (isDemoMode) {
      localStorage.setItem(`mm_emails_demo_user`, JSON.stringify(updated));
      if (isAlreadySoftDeleted) toast.success("Email permanently deleted (Demo Mode)");
      return;
    }

    if (!firebaseConfigured || user.uid.startsWith("uid_")) {
      localStorage.setItem(`mm_emails_${user.uid}`, JSON.stringify(updated));
      if (isAlreadySoftDeleted) toast.success("Email permanently deleted");
      return;
    }

    if (!db) return;
    const emailRef = doc(db, "users", user.uid, "emails", emailId);

    if (isAlreadySoftDeleted) {
      // Permanent Delete in Firestore
      await deleteDoc(emailRef);
      toast.success("Email permanently deleted from cloud");
    } else {
      // Soft Delete in Firestore
      await updateDoc(emailRef, { deleted: true });
    }
  };

  const deleteAllEmails = async () => {
    if (!user) return;

    const updated = emails.map((e) => ({ ...e, deleted: true }));
    setEmails(updated);

    if (isDemoMode) {
      localStorage.setItem(`mm_emails_demo_user`, JSON.stringify(updated));
      toast.success("All emails marked as deleted (Demo Mode)");
      return;
    }

    if (!firebaseConfigured || user.uid.startsWith("uid_")) {
      localStorage.setItem(`mm_emails_${user.uid}`, JSON.stringify(updated));
      toast.success("All emails marked as deleted");
      return;
    }

    if (!db) return;
    try {
      const batch = writeBatch(db);
      emails.forEach((email) => {
        if (!email.deleted) {
          const ref = doc(db!, "users", user.uid, "emails", email.id);
          batch.update(ref, { deleted: true });
        }
      });
      await batch.commit();
      toast.success("All emails successfully deleted");
    } catch (error) {
      console.error("Failed to delete all emails:", error);
      toast.error("Failed to delete all emails");
    }
  };

  const recoverAllDeletedEmails = async () => {
    if (!user) return;

    const updated = emails.map((e) => ({ ...e, deleted: false }));
    setEmails(updated);

    if (isDemoMode) {
      localStorage.setItem(`mm_emails_demo_user`, JSON.stringify(updated));
      toast.success("All deleted emails recovered (Demo Mode)");
      return;
    }

    if (!firebaseConfigured || user.uid.startsWith("uid_")) {
      localStorage.setItem(`mm_emails_${user.uid}`, JSON.stringify(updated));
      toast.success("All deleted emails recovered");
      return;
    }

    if (!db) return;
    try {
      const batch = writeBatch(db);
      emails.forEach((email) => {
        if (email.deleted) {
          const ref = doc(db!, "users", user.uid, "emails", email.id);
          batch.update(ref, { deleted: false });
        }
      });
      await batch.commit();
      toast.success("All deleted emails successfully recovered");
    } catch (error) {
      console.error("Failed to recover deleted emails:", error);
      toast.error("Failed to recover deleted emails");
    }
  };

  const connectGoogleCalendar = async (apiKey: string, calendarId: string) => {
    if (!user) return;

    if (!apiKey.trim() || !calendarId.trim()) {
      toast.error("Missing fields", {
        description: "Please enter both your Google Calendar API Key and Calendar ID.",
      });
      return;
    }

    await savePreferences({
      calendarConnected: true,
      calendarEmail: calendarId.trim(),
      googleCalendarApiKey: apiKey.trim(),
      googleCalendarId: calendarId.trim(),
    });
    toast.success("Google Calendar connected!", {
      description: `API key saved. Calendar ID: ${calendarId.trim()}`,
    });
  };

  const disconnectGoogleCalendar = async () => {
    if (!user) return;
    await savePreferences({
      calendarConnected: false,
      calendarEmail: "",
      googleCalendarApiKey: "",
      googleCalendarId: "",
    });
    toast.info("Google Calendar disconnected.");
  };

  const uid = user?.uid;
  const cacheSummary = useCallback(async (id: string, length: SummaryLength, summary: string) => {
    if (!uid) return;
    const merge = (list: Email[]) => list.map((mail) =>
      mail.id === id
        ? { ...mail, summariesByLength: { ...mail.summariesByLength, [length]: summary } }
        : mail,
    );
    if (isDemoMode || !firebaseConfigured || uid.startsWith("uid_")) {
      const key = `mm_emails_${uid}`;
      const stored = localStorage.getItem(key);
      if (stored) localStorage.setItem(key, JSON.stringify(merge(JSON.parse(stored))));
      setEmails(merge);
    } else if (db) {
      // The mailbox snapshot updates React. Patch one field so concurrent edits survive.
      await updateDoc(doc(db, "users", uid, "emails", id), {
        [`summariesByLength.${length}`]: summary,
      });
    }
  }, [uid, isDemoMode]);

  const savePreferences = async (prefs: Partial<UserPreferences>) => {
    if (!user) return;

    const updatedPrefs = { ...preferences, ...prefs };
    setPreferences(updatedPrefs);

    if (isDemoMode) {
      localStorage.setItem(`mm_prefs_demo_user`, JSON.stringify(updatedPrefs));
      return;
    }

    if (!firebaseConfigured || user.uid.startsWith("uid_")) {
      localStorage.setItem(`mm_prefs_${user.uid}`, JSON.stringify(updatedPrefs));
      return;
    }

    if (!db) return;
    const settingsRef = doc(db, "users", user.uid, "settings", "preferences");
    // A full write, not a merge: updatedPrefs holds every known key, and keys older
    // versions stored (dropped by knownPrefs) are removed from the doc.
    await setDoc(settingsRef, updatedPrefs);
  };

  const resetEmailSync = async () => {
    if (!user) return;

    // Clear list of emails from local state
    setEmails([]);

    // Remove last UID and cached emails from local storage
    if (isDemoMode) {
      localStorage.removeItem("mm_lastuid_demo_user");
      localStorage.setItem("mm_emails_demo_user", JSON.stringify([]));
    } else {
      localStorage.removeItem(`mm_lastuid_${user.uid}`);
      localStorage.setItem(`mm_emails_${user.uid}`, JSON.stringify([]));
    }

    // Also clear from Firestore if cloud DB is active!
    if (!isDemoMode && firebaseConfigured && !user.uid.startsWith("uid_") && db) {
      try {
        const { getDocs } = await import("firebase/firestore");
        const emailsCollection = collection(db, "users", user.uid, "emails");
        const snapshot = await getDocs(emailsCollection);
        const batch = writeBatch(db);
        snapshot.docs.forEach((doc) => {
          batch.delete(doc.ref);
        });
        await batch.commit();
      } catch (err) {
        console.error("Failed to clear cloud emails:", err);
      }
    }

    toast.success(
      "Sync database cleared! Click 'Sync Mail' on the dashboard to fetch and summarize your emails again.",
    );
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        emails,
        preferences,
        firebaseConfigured,
        isDemoMode,
        syncStatus,
        syncProgress,
        signIn,
        signUp,
        logOut,
        enterDemoMode,
        syncMail,
        lastFetchedUid,
        updateEmailCategory,
        updateEmailReadStatus,
        deleteEmail,
        deleteAllEmails,
        recoverAllDeletedEmails,
        connectGoogleCalendar,
        disconnectGoogleCalendar,
        cacheSummary,
        savePreferences,
        resetEmailSync,
        darkMode,
        setDarkMode,
        profileName,
        rememberDisplayName,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
