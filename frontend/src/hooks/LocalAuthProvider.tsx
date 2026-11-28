import { useCallback, useEffect, useRef, useState, type Context, type ReactNode } from "react";
import { toast } from "sonner";
import { localMailFn, type LocalAccount, type ModelStatus } from "@/lib/api/local.functions";
import type { Email, EmailCategory } from "@/lib/mock-data";
import { sampleMail } from "@/lib/triage";
import { applyDark, readStoredDark } from "@/lib/theme";
import { summaryLength, type SummaryLength } from "@/lib/summary-length";
import type { AuthContextType, SyncMode, SyncStatusType, UserPreferences } from "./useAuth";

const SELECTED = "mm_local_imap_account";
const DEMO = "demo";
const empty = async () => {};

export function LocalAuthProvider({
  context: Context,
  defaults,
  children,
}: {
  context: Context<AuthContextType | null>;
  defaults: UserPreferences;
  children: ReactNode;
}) {
  const [selected, setSelected] = useState("");
  const [lastUid, setLastUid] = useState(0);
  const [accounts, setAccounts] = useState<LocalAccount[]>([]);
  const [emails, setEmails] = useState<Email[]>([]);
  const [preferences, setPreferences] = useState(defaults);
  const [model, setModel] = useState<ModelStatus>("loading");
  const [loading, setLoading] = useState(true);
  const [syncStatus, setSyncStatus] = useState<SyncStatusType>("idle");
  const [darkMode, setDarkState] = useState(true);
  const accountRef = useRef("");
  const requestSequence = useRef(0);
  const pendingPreferences = useRef(0);
  const preferenceWrites = useRef(Promise.resolve());

  const refreshAccounts = useCallback(async () => {
    const result = await localMailFn({ data: { action: "accounts" } });
    if (result.accounts) setAccounts(result.accounts);
    return result.accounts;
  }, []);
  const select = useCallback(
    (id: string) => {
      accountRef.current = id;
      requestSequence.current += 1;
      localStorage.setItem(SELECTED, id);
      setSelected(id);
      setLastUid(0);
      setSyncStatus("idle");
      setEmails(id === DEMO ? sampleMail : []);
      setPreferences({
        ...defaults,
        ...(id === DEMO ? JSON.parse(localStorage.getItem("mm_local_demo_prefs") || "{}") : {}),
      });
    },
    [defaults],
  );
  const refresh = useCallback(
    async (id: string) => {
      const seq = ++requestSequence.current;
      const result = await localMailFn({ data: { action: "mail", account: id } });
      if (id !== accountRef.current || seq !== requestSequence.current) return;
      if (result.emails) setEmails(result.emails);
      if (result.preferences && pendingPreferences.current === 0) {
        setPreferences({ ...defaults, ...result.preferences });
      }
      if (result.lastUid !== undefined) setLastUid(result.lastUid);
      setModel(result.model ?? "unavailable");
    },
    [defaults],
  );

  useEffect(() => {
    setDarkState(readStoredDark());
    let current = true;
    void refreshAccounts()
      .then(async (list) => {
        if (!current) return;
        const previous = localStorage.getItem(SELECTED) || "";
        if (previous === DEMO || list?.some((item) => item.id === previous)) {
          select(previous);
          if (previous !== DEMO) await refresh(previous);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [refreshAccounts, refresh, select]);

  useEffect(() => {
    if (!selected || selected === DEMO) return;
    let running = false;
    const timer = window.setInterval(async () => {
      if (running) return;
      running = true;
      try {
        await refresh(selected);
      } catch {
        if (accountRef.current === selected) setModel("unavailable");
      } finally {
        running = false;
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [refresh, selected]);

  async function signIn(email: string) {
    const list = await refreshAccounts();
    const account = list?.find((item) => item.email === email.trim().toLowerCase());
    if (!account) throw new Error("Could not open the verified webmail account.");
    select(account.id);
    await refresh(account.id);
  }

  const requestLocalSummary = useCallback(
    async (id: string, length: SummaryLength, retry = false) => {
      const account = accountRef.current;
      if (!account || account === DEMO) return;
      const result = await localMailFn({ data: { action: "summary", account, id, length, retry } });
      if (result.error) throw new Error(result.error);
      await refresh(account);
    },
    [refresh],
  );

  async function mutate(
    kind: "read" | "category" | "archive" | "archive-all" | "recover-all" | "reset" | "preferences",
    id?: string,
    value?: boolean | string | Partial<UserPreferences>,
  ) {
    const account = accountRef.current;
    if (!account) return;
    if (account === DEMO) {
      setEmails((rows) =>
        kind === "reset"
          ? sampleMail
          : rows.map((mail) => {
              if (kind === "recover-all") return { ...mail, deleted: false };
              if (kind === "archive-all") return { ...mail, deleted: true };
              if (mail.id !== id) return mail;
              if (kind === "read") return { ...mail, unread: Boolean(value) };
              if (kind === "category") return { ...mail, category: value as EmailCategory };
              if (kind === "archive") return { ...mail, deleted: true };
              return mail;
            }),
      );
      return;
    }
    const result = await localMailFn({ data: { action: "mutate", account, kind, id, value } });
    if (result.error) throw new Error(result.error);
    await refresh(account);
  }

  async function savePreferences(prefs: Partial<UserPreferences>) {
    if (accountRef.current === DEMO) {
      const next = { ...preferences, ...prefs };
      localStorage.setItem("mm_local_demo_prefs", JSON.stringify(next));
      setPreferences(next);
      return;
    }
    pendingPreferences.current += 1;
    setPreferences((previous) => ({ ...previous, ...prefs }));
    const account = accountRef.current;
    const write = preferenceWrites.current.then(async () => {
      const result = await localMailFn({
        data: {
          action: "mutate",
          account,
          kind: "preferences",
          value: prefs,
        },
      });
      if (result.error) throw new Error(result.error);
    });
    preferenceWrites.current = write.catch(() => {});
    try {
      await write;
    } finally {
      pendingPreferences.current -= 1;
      const current = accountRef.current;
      if (current && current !== DEMO) await refresh(current);
    }
  }

  async function syncMail(mode: SyncMode = "since_last", count = 15, skipCount = 0) {
    const account = accountRef.current;
    if (account === DEMO) {
      toast.info("This is the sample inbox.");
      return;
    }
    if (!account) return;
    setSyncStatus("fetching");
    try {
      const password = sessionStorage.getItem("mm_password");
      if (!password) throw new Error("Please sign in again to fetch new mail.");
      const result = await localMailFn({
        data: {
          action: "sync",
          password,
          account,
          mode,
          skipCount,
          count,
          length: summaryLength(preferences.summaryLength),
        },
      });
      if (account !== accountRef.current) return;
      if (result.error) throw new Error(result.error);
      await refresh(account);
      toast.success(result.count ? `Fetched ${result.count} new messages.` : "No new messages.");
      setSyncStatus("complete");
    } catch (err) {
      if (account !== accountRef.current) return;
      toast.error(err instanceof Error ? err.message : "Webmail sync failed.");
      setSyncStatus("error");
      await refreshAccounts();
    }
  }

  const isDemoMode = selected === DEMO;
  const current = accounts.find((account) => account.id === selected);
  const user = isDemoMode
    ? { uid: DEMO, email: "demo.student@iit.ac.in" }
    : current
      ? { uid: current.id, email: current.email }
      : null;
  return (
    <Context.Provider
      value={{
        user,
        loading,
        emails,
        preferences,
        firebaseConfigured: false,
        isDemoMode,
        syncStatus,
        syncProgress: { total: 0, processed: 0 },
        lastFetchedUid: lastUid,
        darkMode,
        setDarkMode: (dark) => {
          applyDark(dark);
          setDarkState(dark);
        },
        profileName: preferences.displayName?.trim() || user?.email?.split("@")[0] || "Student",
        rememberDisplayName: () => {},
        signIn,
        signUp: signIn,
        logOut: async () => { sessionStorage.removeItem("mm_password"); select(""); },
        enterDemoMode: async () => select(DEMO),
        syncMail,
        savePreferences,
        cacheSummary: empty,
        updateEmailReadStatus: (id, unread) => mutate("read", id, unread),
        updateEmailCategory: (id, category) => mutate("category", id, category),
        deleteEmail: (id) => mutate("archive", id),
        deleteAllEmails: () => mutate("archive-all"),
        recoverAllDeletedEmails: () => mutate("recover-all"),
        resetEmailSync: () => mutate("reset"),
        connectGoogleCalendar: empty,
        disconnectGoogleCalendar: empty,
        local: {
          model,
          requestLocalSummary,
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}
