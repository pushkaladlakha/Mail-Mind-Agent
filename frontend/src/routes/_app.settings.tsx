import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { Switch } from "@/components/ui/switch";
import { SUMMARY_LABELS, summaryLength } from "@/lib/summary-length";
import { Slider } from "@/components/ui/slider";
import { useAuth } from "@/hooks/useAuth";
import {
  Shield,
  CheckCircle,
  AlertTriangle,
  Key,
  CalendarRange,
  Eye,
  EyeOff,
  RefreshCw,
  Trash2,
  Check,
} from "lucide-react";
import { UserPreferences } from "@/hooks/useAuth";

export const Route = createFileRoute("/_app/settings")({
  head: () => ({ meta: [{ title: "Settings — Mail Mind" }] }),
  component: SettingsPage,
});

/** The preferences this form edits and saves with "Save changes". */
type FormValues = Pick<
  UserPreferences,
  "summaryLength" | "notifyImportant" | "notifyDigest" | "autoSyncCalendar"
> & { displayName: string };
const FIELDS = [
  "summaryLength",
  "notifyImportant",
  "notifyDigest",
  "autoSyncCalendar",
  "displayName",
] as const;
/** Fields with validation, in page order (the first invalid one gets focus). */
type Checked = "displayName";
const CHECKED: Checked[] = ["displayName"];
const NAME_MAX = 60;
/** Firestore only resolves once the server acknowledges; offline that can take a while. */
const PENDING_AFTER_MS = 4000;
type Phase = "idle" | "saving" | "saved" | "pending" | "unchanged" | "invalid" | "error";

/** One normaliser for initial state, resets and change detection; stored prefs can miss keys. */
function toForm(p: Partial<UserPreferences>): FormValues {
  return {
    summaryLength: summaryLength(p.summaryLength),
    notifyImportant: !!p.notifyImportant,
    notifyDigest: !!p.notifyDigest,
    autoSyncCalendar: !!p.autoSyncCalendar,
    displayName: (p.displayName ?? "").trim(),
  };
}

/** Only changed fields are checked, so an old saved value never blocks an unrelated edit. */
function validate(v: FormValues, changed: ReadonlySet<string>): Partial<Record<Checked, string>> {
  const errors: Partial<Record<Checked, string>> = {};
  if (changed.has("displayName") && v.displayName.length > NAME_MAX) {
    errors.displayName = `Use ${NAME_MAX} characters or fewer.`;
  }
  return errors;
}

function SettingsPage() {
  const navigate = useNavigate();
  const { 
    preferences, 
    savePreferences, 
    firebaseConfigured, 
    user, 
    isDemoMode, 
    logOut, 
    connectGoogleCalendar, 
    disconnectGoogleCalendar,
    resetEmailSync,
    darkMode,
    setDarkMode,
    profileName,
    local,
  } = useAuth();

  const saved = useMemo(() => toForm(preferences), [preferences]);
  const savedKey = JSON.stringify(saved);
  const [form, setForm] = useState<FormValues>(saved);
  // Re-sync only when a value this form owns changes. Connecting the calendar also writes
  // preferences, and must not wipe unsaved edits here.
  useEffect(() => setForm(JSON.parse(savedKey) as FormValues), [savedKey]);

  const [phase, setPhase] = useState<Phase>("idle");
  const [errors, setErrors] = useState<Partial<Record<Checked, string>>>({});
  const savingRef = useRef(false);
  const phaseTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const nameRef = useRef<HTMLInputElement>(null);
  const fieldRefs = { displayName: nameRef };
  useEffect(() => () => clearTimeout(phaseTimer.current), []);

  const current = toForm(form);
  const changed = FIELDS.filter((k) => current[k] !== saved[k]);
  const dirty = changed.length > 0;
  const lengthLabel = SUMMARY_LABELS[summaryLength(form.summaryLength)];

  function show(next: Phase, holdMs?: number) {
    clearTimeout(phaseTimer.current);
    setPhase(next);
    if (holdMs) phaseTimer.current = setTimeout(() => setPhase("idle"), holdMs);
  }

  function update(patch: Partial<FormValues>) {
    setForm((f) => ({ ...f, ...patch }));
    setErrors((prev) => {
      const next = { ...prev };
      for (const key of Object.keys(patch)) delete next[key as Checked];
      return next;
    });
    if (phase === "invalid" || phase === "error" || phase === "unchanged") show("idle");
  }

  // Enter in any single-line field submits the form (native implicit submission) and lands here.
  async function handleSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (savingRef.current) return; // a save is already running; ignore repeated Enter presses
    if (!dirty) {
      setErrors({});
      show("unchanged", 2500);
      return;
    }
    const found = validate(current, new Set(changed));
    setErrors(found);
    const firstInvalid = CHECKED.find((k) => found[k]);
    if (firstInvalid) {
      show("invalid");
      fieldRefs[firstInvalid].current?.focus();
      return;
    }

    savingRef.current = true;
    show("saving");
    // darkMode: keep the account copy in step with the theme this device already applied.
    const write = savePreferences({ ...current, darkMode });
    write.catch((err) => {
      console.error("Failed to save settings:", err);
      show("error");
    });
    try {
      const outcome = await Promise.race([
        write.then(() => "saved" as const),
        new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), PENDING_AFTER_MS)),
      ]);
      show(outcome, outcome === "saved" ? 2500 : 6000);
    } catch {
      // Reported by write.catch above.
    } finally {
      savingRef.current = false;
    }
  }

  const statusText: Record<Phase, string> = {
    idle: dirty ? "Unsaved changes" : "",
    saving: "Saving…",
    saved: dirty ? "Unsaved changes" : "Saved",
    pending: "Saving will finish when you're back online.",
    unchanged: "No changes to save",
    invalid: "Fix the highlighted field to save.",
    error: "Couldn't save. Try again.",
  };

  const displayEmail = user?.email || "student.24@iit.ac.in";

  return (
    <div className="px-4 pt-4 md:px-8 md:pt-8 max-w-3xl mx-auto space-y-8">
      <div>
        <h1 className="text-4xl font-normal tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Tune how Mail Mind summarizes, notifies, and syncs.
        </p>
      </div>

      {/* Every button except "Save changes" is type="button", so Enter in a field can only save. */}
      <form
        noValidate
        onSubmit={handleSave}
        onKeyDown={(e) => {
          // Textareas keep plain Enter for new lines; Cmd/Ctrl+Enter saves instead.
          if (
            e.key === "Enter" &&
            (e.metaKey || e.ctrlKey) &&
            e.target instanceof HTMLTextAreaElement
          ) {
            e.preventDefault();
            e.currentTarget.requestSubmit();
          }
        }}
        className="relative space-y-8"
      >
        <section className="bg-surface rounded-lg border border-border p-6 space-y-4">
          <div>
            <h3 className="font-bold">Personal Profile</h3>
            <p className="text-sm text-muted-foreground mt-1">
              Configure how you are addressed throughout the workspace.
            </p>
          </div>
          <div className="space-y-2 max-w-md text-left">
            <label htmlFor="settings-display-name" className="text-xs font-semibold text-foreground">Your Display Name</label>
            <input
              id="settings-display-name"
              ref={nameRef}
              type="text"
              autoComplete="name"
              value={form.displayName}
              onChange={(e) => update({ displayName: e.target.value })}
              placeholder={profileName}
              aria-invalid={!!errors.displayName}
              aria-describedby={errors.displayName ? "settings-display-name-error" : undefined}
              className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent aria-[invalid=true]:border-foreground transition-all font-semibold"
            />
            {errors.displayName && (
              <p id="settings-display-name-error" className="text-xs text-foreground">
                {errors.displayName}
              </p>
            )}
          </div>
        </section>

        {/* Demo Mode Configuration Panel */}
        {isDemoMode && (
          <section className="bg-surface rounded-lg border border-border p-6 space-y-4">
            <h3 className="font-bold flex items-center gap-2">
              <span className="size-2 rounded-full bg-muted-foreground animate-pulse" />
              Demo Mode Configuration
            </h3>
            <div className="bg-muted border border-muted-foreground rounded-md p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-foreground">Current Status: Demo Mode Active</p>
                <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                  You are currently triaging sample IIT-style emails. Exit or log out to connect a real mailbox.
                </p>
              </div>
              <div className="flex gap-2 shrink-0">
                <button
                  type="button"
                  onClick={async () => {
                    await logOut();
                    navigate({ to: "/connect" });
                  }}
                  className="bg-academic text-primary-foreground px-4 py-2 rounded-lg text-xs font-bold  hover:opacity-90 active:scale-[0.98] cursor-pointer"
                >
                  Connect Real Account
                </button>
              </div>
            </div>
          </section>
        )}

        <section className="bg-surface rounded-lg border border-border p-6 space-y-6">
          <div>
            <h3 className="font-bold">Summary length</h3>
            <p className="text-sm text-muted-foreground mt-1">
              How much detail the AI should include in summaries.
            </p>
          </div>
          <div className="space-y-3">
            <div className="flex justify-between text-xs font-sans text-muted-foreground">
              <span>Short</span>
              <span>Medium</span>
              <span>Detailed</span>
            </div>
            <Slider
              value={[form.summaryLength]}
              onValueChange={(v) => update({ summaryLength: v[0] })}
              min={1}
              max={3}
              step={1}
            />
            <div className="text-sm font-semibold text-accent">{lengthLabel}</div>
          </div>
        </section>

        <section className="bg-surface rounded-lg border border-border p-6 space-y-5">
          <h3 className="font-bold">Notifications</h3>
          <Row
            title="Important email alerts"
            desc="Push a toast when something high-priority arrives."
            checked={form.notifyImportant}
            onChange={(v) => update({ notifyImportant: v })}
          />
          <Row
            title="Daily digest"
            desc="Get a 9 AM summary of overnight academic mail."
            checked={form.notifyDigest}
            onChange={(v) => update({ notifyDigest: v })}
          />
        </section>

        <section className="bg-surface rounded-lg border border-border p-6 space-y-5">
          <h3 className="font-bold">Appearance</h3>
          <Row
            title="Dark mode"
            desc="Use the dark theme on this device. Applies straight away."
            checked={darkMode}
            onChange={setDarkMode}
          />
        </section>

        {!local && <CalendarSection
          preferences={preferences}
          sync={form.autoSyncCalendar}
          setSync={(v) => update({ autoSyncCalendar: v })}
          connectGoogleCalendar={connectGoogleCalendar}
          disconnectGoogleCalendar={disconnectGoogleCalendar}
        />}

        {/* Cache & Sync Management */}
        <section className="bg-surface rounded-lg border border-border p-6 space-y-4">
          <div>
            <h3 className="font-bold flex items-center gap-2">
              <RefreshCw className="size-4 text-accent animate-spin-slow" />
              Cache & Sync Management
            </h3>
            <p className="text-sm text-muted-foreground mt-1">
              Force Mail Mind to wipe locally cached emails and pull them fresh from the IMAP mail server.
            </p>
          </div>
          <div className="bg-destructive/5 border border-destructive/20 rounded-md p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-destructive">Wipe & Resync Database</p>
              <p className="text-xs text-muted-foreground mt-0.5 leading-relaxed">
                If your summaries look incorrect or were generated using old mockup keys, clearing the sync database re-runs both stages on every email: the trained classifier and the summarisation model.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                if (confirm("Are you sure you want to clear your email sync history? This will remove all currently fetched emails and reset the sync token. Your university webmail is entirely untouched.")) {
                  resetEmailSync();
                }
              }}
              className="bg-destructive hover:bg-destructive/95 text-destructive-foreground px-4 py-2.5 rounded-lg text-xs font-bold  active:scale-[0.98] cursor-pointer inline-flex items-center gap-1.5 transition-all self-start sm:self-center shrink-0"
            >
              <Trash2 className="size-3.5" />
              Reset Sync Database
            </button>
          </div>
        </section>

        {local ? (
          <section className="bg-surface rounded-lg border border-border p-6 space-y-4">
            <h3 className="font-bold">Local storage</h3>
            <p className="text-sm text-muted-foreground">Mail and summaries are stored on this Mac.</p>
            <p className="text-sm">Gemma is {local.model}.</p>
          </section>
        ) : <section className="bg-surface rounded-lg border border-border p-6 space-y-4">
          <h3 className="font-bold flex items-center gap-2">
            <Shield className="size-4 text-accent" />
            Firebase Integration Status
          </h3>

          {firebaseConfigured ? (
            <div className="bg-success/5 border border-success/20 rounded-md p-4 flex gap-3">
              <CheckCircle className="size-5 text-success shrink-0 mt-0.5" />
              <div>
                <h4 className="text-sm font-bold text-success">Cloud Storage Connected</h4>
                <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                  Mail Mind is successfully connected to your Google Firebase project! All email summaries, category edits, and settings are securely saved in the cloud under your personal user profile.
                </p>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="bg-warning/5 border border-warning/20 rounded-md p-4 flex gap-3">
                <AlertTriangle className="size-5 text-warning shrink-0 mt-0.5" />
                <div>
                  <h4 className="text-sm font-bold text-warning">Offline/Demo Mode</h4>
                  <p className="text-xs text-muted-foreground mt-1 leading-relaxed">
                    The application is running in fully-functional Offline/Demo Mode. Your data is successfully synced in real-time, but is preserved locally inside your browser's <code className="font-sans bg-muted px-1.5 py-0.5 rounded">localStorage</code>.
                  </p>
                </div>
              </div>

              {!isDemoMode && (
                <div className="bg-muted rounded-md p-4 space-y-3">
                  <div className="flex items-center gap-2 text-xs font-bold text-muted-foreground uppercase tracking-wider">
                    <Key className="size-3.5" />
                    How to Connect Firebase Cloud
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    To connect to active cloud databases, simply open the <code className="font-sans bg-surface border px-1 rounded">.env</code> file in your project root and populate it with your Firebase console client keys:
                  </p>
                  <pre className="text-[10px] font-sans bg-background p-3 rounded-lg border border-border overflow-x-auto text-muted-foreground select-all">
{`VITE_FIREBASE_API_KEY=AIzaSy...
VITE_FIREBASE_AUTH_DOMAIN=your-app.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your-app
VITE_FIREBASE_STORAGE_BUCKET=your-app.appspot.com
VITE_FIREBASE_MESSAGING_SENDER_ID=123456789
VITE_FIREBASE_APP_ID=1:123456789:web:abcd1234`}
                  </pre>
                </div>
              )}
            </div>
          )}
        </section>}

        {/* Sticky so the status stays visible when Enter is pressed in a field near the top. */}
        <div className="sticky bottom-0 z-10 -mx-4 md:-mx-8 px-4 md:px-8 py-4 bg-background border-t border-border flex items-center justify-end gap-4">
          <p
            role="status"
            aria-live="polite"
            className={`inline-flex items-center gap-2 text-sm ${
              phase === "invalid" || phase === "error" ? "text-foreground" : "text-muted-foreground"
            }`}
          >
            {phase === "saved" && !dirty && <Check className="size-4" aria-hidden="true" />}
            {statusText[phase]}
          </p>
          <button
            type="submit"
            disabled={phase === "saving"}
            className="bg-academic text-primary-foreground px-5 py-2.5 rounded-lg text-sm font-bold hover:opacity-90 active:scale-[0.98] cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Save changes
          </button>
        </div>
      </form>
    </div>
  );
}

function Row({
  title,
  desc,
  checked,
  onChange,
}: {
  title: string;
  desc: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-6">
      <div>
        <div className="font-semibold text-sm">{title}</div>
        <div className="text-xs text-muted-foreground mt-0.5">{desc}</div>
      </div>
      <Switch checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

function CalendarSection({
  preferences,
  sync,
  setSync,
  connectGoogleCalendar,
  disconnectGoogleCalendar,
}: {
  preferences: UserPreferences;
  sync: boolean;
  setSync: (v: boolean) => void;
  connectGoogleCalendar: (apiKey: string, calendarId: string) => Promise<void>;
  disconnectGoogleCalendar: () => Promise<void>;
}) {
  const [apiKey, setApiKey] = useState(preferences.googleCalendarApiKey || "");
  const [calendarId, setCalendarId] = useState(preferences.googleCalendarId || "");
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const apiKeyRef = useRef<HTMLInputElement>(null);
  const calendarIdRef = useRef<HTMLInputElement>(null);
  const disconnectRef = useRef<HTMLButtonElement>(null);
  const focusAfterConnect = useRef(false);

  useEffect(() => {
    setApiKey(preferences.googleCalendarApiKey || "");
    setCalendarId(preferences.googleCalendarId || "");
  }, [preferences.googleCalendarApiKey, preferences.googleCalendarId]);

  // The inputs unmount once connected; keep keyboard focus in this section.
  useEffect(() => {
    if (preferences.calendarConnected && focusAfterConnect.current) disconnectRef.current?.focus();
    focusAfterConnect.current = false;
  }, [preferences.calendarConnected]);

  const handleConnect = async () => {
    if (saving) return;
    if (!apiKey.trim()) return apiKeyRef.current?.focus();
    if (!calendarId.trim()) return calendarIdRef.current?.focus();
    setSaving(true);
    focusAfterConnect.current = true;
    try {
      await connectGoogleCalendar(apiKey, calendarId);
    } finally {
      setSaving(false);
    }
  };

  // These fields are saved by "Connect", not "Save changes", so Enter here connects instead
  // of submitting the settings form. (Skipped while an input method is composing text.)
  const connectOnEnter = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void handleConnect();
  };

  const maskKey = (key: string) => {
    if (key.length <= 8) return "••••••••";
    return key.substring(0, 4) + "••••••••" + key.substring(key.length - 4);
  };

  return (
    <section className="bg-surface rounded-lg border border-border p-6 space-y-5">
      <h3 className="font-bold flex items-center justify-between">
        <span className="flex items-center gap-2">
          <CalendarRange className="size-4 text-accent" />
          Calendar Integration
        </span>
        {preferences.calendarConnected && (
          <span className="text-[10px] bg-success/10 text-success px-2 py-0.5 rounded-full font-bold border border-success/20">
            Connected
          </span>
        )}
      </h3>
      <Row
        title="Auto-sync extracted dates"
        desc="Push deadlines and exam dates to your Google Calendar."
        checked={sync}
        onChange={setSync}
      />

      {preferences.calendarConnected ? (
        <div className="space-y-3">
          <div className="bg-success/5 border border-success/20 rounded-md p-4 space-y-2">
            <div className="flex items-center justify-between">
              <div className="space-y-0.5">
                <div className="text-xs text-muted-foreground">API Key</div>
                <div className="text-sm font-sans font-semibold text-foreground">
                  {showKey ? preferences.googleCalendarApiKey : maskKey(preferences.googleCalendarApiKey || "")}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="text-muted-foreground hover:text-foreground transition-colors"
              >
                {showKey ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            <div className="space-y-0.5">
              <div className="text-xs text-muted-foreground">Calendar ID</div>
              <div className="text-sm font-semibold text-foreground select-all">
                {preferences.googleCalendarId}
              </div>
            </div>
          </div>
          <button
            ref={disconnectRef}
            type="button"
            onClick={disconnectGoogleCalendar}
            className="text-xs text-destructive hover:underline font-bold"
          >
            Disconnect Calendar
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-xs text-muted-foreground leading-relaxed">
            Paste your Google Calendar API key and Calendar ID below to automatically push exam dates, deadlines, and events to your calendar.
          </p>
          <a
            href="https://github.com/pushkaladlakha/Mail-Mind-Agent/blob/main/GOOGLE_CALENDAR_SETUP.md"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[10px] font-bold text-accent hover:underline"
          >
            📖 How to get your API Key & Calendar ID →
          </a>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">Google Calendar API Key</label>
              <input
                ref={apiKeyRef}
                type={showKey ? "text" : "password"}
                autoComplete="off"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                onKeyDown={connectOnEnter}
                placeholder="AIzaSy..."
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm font-sans placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all"
              />
              <button
                type="button"
                onClick={() => setShowKey(!showKey)}
                className="text-[10px] text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
              >
                {showKey ? <EyeOff className="size-3" /> : <Eye className="size-3" />}
                {showKey ? "Hide" : "Show"} key
              </button>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-foreground">Calendar ID</label>
              <input
                ref={calendarIdRef}
                type="text"
                value={calendarId}
                onChange={(e) => setCalendarId(e.target.value)}
                onKeyDown={connectOnEnter}
                placeholder="your-email@gmail.com or calendar ID"
                className="w-full bg-background border border-border rounded-lg px-3 py-2 text-sm font-sans placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-accent/30 focus:border-accent transition-all"
              />
              <p className="text-[10px] text-muted-foreground">Usually your Gmail address, or find it in Google Calendar → Settings → Calendar ID.</p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleConnect}
            disabled={saving || !apiKey.trim() || !calendarId.trim()}
            className="bg-accent text-primary-foreground px-4 py-2 rounded-lg text-xs font-bold hover:opacity-90 active:scale-[0.97] cursor-pointer inline-flex items-center gap-1.5 transition-all disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {saving ? "Saving..." : "Connect Google Calendar"}
          </button>
        </div>
      )}
    </section>
  );
}
