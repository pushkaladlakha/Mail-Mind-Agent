import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Link } from "@tanstack/react-router";
import { toast } from "sonner";
import {
  Archive,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Mail,
  Menu,
  Moon,
  PanelRight,
  RefreshCw,
  Search,
  Settings,
  Sun,
  X,
} from "lucide-react";
import { AccountMenu } from "./AccountMenu";
import { EmailSummary } from "./EmailSummary";
import { useAuth } from "@/hooks/useAuth";
import {
  bucketLabel,
  bucketOf,
  buckets,
  preview,
  sampleMail,
  type Bucket,
  type Message,
} from "@/lib/triage";
import "./triage.css";

type Folder = "Inbox" | Bucket;
const splitStorageKey = "mm_inbox_split";
const defaultSplit = 36;
const clampSplit = (value: number) => Math.min(100, Math.max(0, Math.round(value)));
const initials = (name: string) =>
  name
    .replace(/^(Dr\.|Prof\.)\s*/i, "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
const time = (date: string) =>
  new Date(date).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const dateLabel = (date: string) =>
  new Date(date).toLocaleDateString("en-US", { month: "short", day: "numeric" });
function dayLabel(date: string) {
  const day = new Date(date).toDateString();
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  return day === new Date().toDateString()
    ? "Today"
    : day === yesterday.toDateString()
      ? "Yesterday"
      : dateLabel(date);
}
function Signal({ bucket }: { bucket: Bucket }) {
  return (
    <span aria-hidden="true" className={"signal s" + buckets.indexOf(bucket)}>
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}
function Inspector({
  mail,
  trace,
  toggleTrace,
  sample,
  previewOnly,
}: {
  mail: Message;
  trace: boolean;
  toggleTrace: () => void;
  sample: boolean;
  previewOnly: boolean;
}) {
  return (
    <div className="reading" key={mail.id}>
      <span className="category">
        <Signal bucket={bucketOf(mail)} />
        {bucketLabel(bucketOf(mail))}
      </span>
      <h1>{mail.subject}</h1>
      <div className="byline">
        <span className="avatar">{initials(mail.sender)}</span>
        <div>
          <strong>{mail.sender}</strong>
          <small>{mail.senderEmail}</small>
        </div>
        <time>
          {dateLabel(mail.receivedAt)}
          <br />
          {time(mail.receivedAt)}
        </time>
      </div>
      <section className="summary" aria-label="Summary">
        <header>
          <h2>Summary</h2>
        </header>
        <div className="extracted">
          {previewOnly ? (
            !mail.actions?.length && <p className="summary-text">{mail.summary}</p>
          ) : (
            <EmailSummary mail={mail} />
          )}
          <h3>Action items</h3>
          {mail.actions?.length ? (
            <ul>
              {mail.actions.map((action) => (
                <li key={action}>{action}</li>
              ))}
            </ul>
          ) : mail.actionRequired != null ? (
            <p>
              {mail.actionRequired
                ? "Action needed. The summary says what to do."
                : "No action needed."}
            </p>
          ) : (
            <p>No action items extracted.</p>
          )}
          <h3>Deadlines</h3>
          {mail.extractedDates.length ? (
            mail.extractedDates.map((d, i) => (
              <div className="due" key={i}>
                <CalendarDays size={14} />
                <span>
                  <b>{d.allDay ? dateLabel(d.date) : `${dateLabel(d.date)} · ${time(d.date)}`}</b>{" "}
                  <span>{d.label}</span>
                </span>
              </div>
            ))
          ) : (
            <p>No deadlines extracted.</p>
          )}
        </div>
        <button className="trace-toggle" onClick={toggleTrace} aria-expanded={trace}>
          Pipeline trace <ChevronDown size={15} className={trace ? "rotate" : ""} />
        </button>
        {trace && (
          <dl className="trace-values">
            {sample && <dt className="sample-note">Sample telemetry</dt>}
            {[
              ["Regex hit", mail.trace?.regex],
              [
                "TF-IDF + RF latency",
                mail.trace?.latency != null ? mail.trace.latency + " ms" : null,
              ],
              [
                "Custom LLM throughput",
                mail.trace?.throughput != null ? mail.trace.throughput.toFixed(1) + " tok/s" : null,
              ],
            ].map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd className={v && k !== "Regex hit" ? "model-value" : undefined}>
                  {v ?? "Unreported"}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>
      <article>{mail.bodySnippet}</article>
    </div>
  );
}

interface WorkspaceProps {
  /** Landing-page preview: no rail, sample mail only, shortcuts scoped to the frame. */
  embedded?: boolean;
  /** Sample messages to show instead of the default demo set. */
  messages?: Message[];
  /** Controlled selection, so a parent can keep other views in step with the inbox. */
  selectedId?: string;
  onSelect?: (id: string) => void;
}

export function TriageWorkspace({
  embedded = false,
  messages,
  selectedId,
  onSelect,
}: WorkspaceProps = {}) {
  const auth = useAuth();
  // Embedded previews (landing page) always run on sample mail and never touch the account.
  const publicView = embedded || !auth.user;
  const root = useRef<HTMLElement>(null);
  const [split, setSplit] = useState(defaultSplit);
  const drag = useRef<{ x: number; split: number; space: number } | null>(null);
  useEffect(() => {
    if (embedded) return;
    try {
      const stored = localStorage.getItem(splitStorageKey);
      if (stored !== null && Number.isFinite(Number(stored))) setSplit(clampSplit(Number(stored)));
    } catch {
      // Resizing still works when browser storage is unavailable.
    }
  }, [embedded]);

  function saveSplit(value: number) {
    setSplit(value);
    try {
      localStorage.setItem(splitStorageKey, String(value));
    } catch {
      // Keep the new width for this visit.
    }
  }
  const [demo, setDemo] = useState<Message[]>(messages ?? sampleMail);
  const [folder, setFolder] = useState<Folder>("Inbox");
  const [unread, setUnread] = useState(false);
  const [query, setQuery] = useState("");
  const [localSelected, setLocalSelected] = useState("");
  const selected = selectedId ?? localSelected;
  function setSelected(id: string) {
    setLocalSelected(id);
    if (id) onSelect?.(id);
  }
  const [pane, setPane] = useState("queue");
  const [trace, setTrace] = useState(false);
  const [batch, setBatch] = useState(15);
  const [oldest, setOldest] = useState(false);
  const finder = useRef<HTMLInputElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const backToQueue = useRef<HTMLButtonElement>(null);
  const openNavigation = useRef<HTMLButtonElement>(null);
  const closeNavigation = useRef<HTMLButtonElement>(null);
  const previousPane = useRef(pane);
  useEffect(() => {
    const from = previousPane.current;
    previousPane.current = pane;
    if (from === pane || !window.matchMedia("(max-width: 780px)").matches) return;
    if (pane === "message") backToQueue.current?.focus({ preventScroll: true });
    else if (pane === "rail") closeNavigation.current?.focus();
    else if (from === "rail") openNavigation.current?.focus();
    else
      (
        rows.current?.querySelector<HTMLButtonElement>('.mail-row[aria-current="true"]') ??
        finder.current
      )?.focus();
  }, [pane]);
  const source = publicView ? demo : auth.emails;
  const local = Boolean(auth.local);
  const all = useMemo(
    () =>
      (source as Message[])
        .filter((m) => !m.deleted)
        .map((mail) => {
          if (
            local ||
            !/<(?:html|div|br|p|table)\b/i.test(mail.bodySnippet) ||
            typeof document === "undefined"
          )
            return mail;
          const template = document.createElement("template");
          template.innerHTML = mail.bodySnippet;
          template.content.querySelectorAll("style,script,head").forEach((el) => el.remove());
          template.content.querySelectorAll("br,p,div,tr").forEach((el) => el.append("\n"));
          return {
            ...mail,
            bodySnippet: (template.content.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim(),
          };
        }),
    [source, local],
  );
  const inFolder = all.filter((m) => folder === "Inbox" || bucketOf(m) === folder);
  const matching = inFolder
    .filter((m) =>
      [m.subject, m.sender, m.bodySnippet].some((s) =>
        s.toLowerCase().includes(query.toLowerCase()),
      ),
    )
    .sort((a, b) => (oldest ? 1 : -1) * (Date.parse(a.receivedAt) - Date.parse(b.receivedAt)));
  const isQueued = (m: Message) => !unread || m.unread;
  const list = matching.filter(isQueued);
  // Keep the reader open when the message drops out of the Unread queue.
  const mail = matching.find((m) => m.id === selected) ?? list[0];
  const index = mail ? list.indexOf(mail) : -1;
  const readerIndex = mail ? matching.indexOf(mail) : -1;
  const previousMail = matching.slice(0, Math.max(0, readerIndex)).reverse().find(isQueued);
  const nextMail = mail ? matching.slice(readerIndex + 1).find(isQueued) : undefined;
  // One theme for the whole app: the `.dark` class on <html>. The preview's toggle is global too.
  const dark = auth.darkMode;
  function toggleTheme() {
    auth.setDarkMode(!dark);
  }
  function setReadStatus(id: string, unread: boolean) {
    if (publicView) {
      setDemo((items) => items.map((m) => (m.id === id ? { ...m, unread } : m)));
      return;
    }
    void auth.updateEmailReadStatus(id, unread).catch(() => {
      toast.error("Could not save the message’s read status.");
    });
  }
  function choose(m: Message, open = true) {
    setSelected(m.id);
    setTrace(false);
    if (open) setPane("message");
    const inspectorVisible = pane === "message" || !window.matchMedia("(max-width: 780px)").matches;
    if (!publicView && m.unread && (open || inspectorVisible)) setReadStatus(m.id, false);
  }
  function move(step: -1 | 1) {
    const next = step === 1 ? nextMail : previousMail;
    if (next) {
      choose(next, false);
      const nextRow =
        rows.current?.querySelectorAll<HTMLButtonElement>(".mail-row")[list.indexOf(next)];
      if (rows.current?.contains(document.activeElement)) nextRow?.focus({ preventScroll: true });
      if (nextRow?.getClientRects().length) nextRow.scrollIntoView({ block: "nearest" });
    }
  }
  function toggleRead() {
    if (mail) setReadStatus(mail.id, !mail.unread);
  }
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // When embedded, shortcuts only apply while focus is inside the preview.
      if (embedded && !root.current?.contains(document.activeElement)) return;
      if (e.key === "Escape") {
        finder.current?.blur();
        setPane("queue");
        return;
      }
      if ((e.target as HTMLElement).closest("input,textarea,select,[contenteditable=true]")) return;
      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        move(e.key === "j" ? 1 : -1);
      }
      if (e.key === "/") {
        e.preventDefault();
        setPane("queue");
        requestAnimationFrame(() => finder.current?.focus());
      }
      if (e.key === "Enter" && mail && !(e.target as HTMLElement).closest("button,a")) choose(mail);
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  function openFolder(f: Folder) {
    setFolder(f);
    setSelected("");
    setUnread(false);
    setQuery("");
    setTrace(false);
    setPane("queue");
  }
  const count = (items: Message[]) => items.filter((m) => m.unread).length;
  const progress = auth.syncStatus;
  const Root = embedded ? "div" : "main";
  return (
    <Root
      ref={root as React.RefObject<HTMLDivElement>}
      className={"triage" + (embedded ? " embedded" : "")}
      data-pane={pane}
      style={embedded ? undefined : ({ "--inbox-share": split / 100 } as CSSProperties)}
    >
      {!embedded && (
        <aside className="rail">
          <div className="wordmark">
            Mail Mind
            <button
              className="mobile-icon"
              ref={closeNavigation}
              aria-label="Close navigation"
              onClick={() => setPane("queue")}
            >
              <X />
            </button>
          </div>
          <div className="rail-nav">
            <div className="eyebrow">Workspace</div>
            <button
              className={"nav-item " + (folder === "Inbox" ? "current" : "")}
              aria-pressed={folder === "Inbox"}
              onClick={() => openFolder("Inbox")}
            >
              <Inbox />
              Inbox <span>{count(all)}</span>
            </button>
            <div className="eyebrow bucket-title">Priority buckets</div>
            {buckets.map((b) => (
              <button
                key={b}
                className={"nav-item " + (folder === b ? "current" : "")}
                aria-pressed={folder === b}
                onClick={() => openFolder(b)}
              >
                <Signal bucket={b} />
                {bucketLabel(b)}
                <span>{count(all.filter((m) => bucketOf(m) === b))}</span>
              </button>
            ))}
            {!publicView && (
              <div className="account-links">
                <Link to="/calendar" className="nav-item">
                  <CalendarDays /> Calendar
                </Link>
                <Link to="/settings" className="nav-item">
                  <Settings /> Settings
                </Link>
                <Link to="/archive" className="nav-item">
                  <Archive /> Archive
                </Link>
              </div>
            )}
          </div>
          <div className="rail-bottom">
            <div className="eyebrow">Pipeline status</div>
            <div className="status">
              <i />
              {progress === "idle" || progress === "complete" ? "Ready" : progress}
            </div>
          </div>
          <div className="account">
            <span className="account-avatar">
              {publicView || auth.isDemoMode ? "D" : auth.profileName.charAt(0).toUpperCase()}
            </span>
            <div>
              <b>{publicView || auth.isDemoMode ? "Demo mailbox" : auth.profileName}</b>
              {!publicView && !auth.isDemoMode && auth.user?.email && (
                <small>{auth.user.email}</small>
              )}
              {publicView ? (
                <Link to="/connect">Connect account</Link>
              ) : (
                <Link to="/settings">Account settings</Link>
              )}
            </div>
          </div>
        </aside>
      )}
      <header className="globalbar">
        {!embedded && (
          <button
            className="mobile-icon"
            ref={openNavigation}
            aria-label="Open navigation"
            onClick={() => setPane("rail")}
          >
            <Menu />
          </button>
        )}
        <span className="desktop-name">Workspace</span>
        <span className="mobile-name">Mail Mind</span>
        <ChevronRight size={13} />
        <strong>{folder === "Inbox" ? folder : bucketLabel(folder)}</strong>
        <div className="top-actions">
          {!publicView && (
            <details className="sync-menu">
              <summary aria-label="Sync options">
                <RefreshCw size={15} /> Sync
              </summary>
              <div>
                <button
                  disabled={!["idle", "complete", "error"].includes(progress)}
                  onClick={() => void auth.syncMail()}
                >
                  Fetch new mail
                </button>
                <label>
                  Message count
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={batch}
                    onChange={(e) => setBatch(Math.min(100, Math.max(1, Number(e.target.value))))}
                  />
                </label>
                <button
                  disabled={!["idle", "complete", "error"].includes(progress)}
                  onClick={() => void auth.syncMail("latest_count", batch)}
                >
                  Fetch latest messages
                </button>
                <button
                  disabled={!["idle", "complete", "error"].includes(progress)}
                  onClick={() => void auth.syncMail("latest_count", batch, auth.emails.length)}
                >
                  Fetch older messages
                </button>
              </div>
            </details>
          )}
          <button
            aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
            onClick={toggleTheme}
          >
            {dark ? <Sun /> : <Moon />}
          </button>
          {!publicView && <AccountMenu compact />}
        </div>
      </header>
      <section className="queue" id={embedded ? undefined : "mail-queue"}>
        <div className="queue-head">
          <div>
            <h2>{folder === "Inbox" ? folder : bucketLabel(folder)}</h2>
            <span className="total">{inFolder.length}</span>
          </div>
          <button className="order" title="Change sort order" onClick={() => setOldest(!oldest)}>
            {oldest ? <ArrowUp /> : <ArrowDown />}
            {oldest ? "Oldest" : "Newest"}
          </button>
        </div>
        <label className="search">
          <Search />
          <input
            ref={finder}
            aria-label="Search mail"
            placeholder="Search mail..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <kbd>/</kbd>
        </label>
        <div className="tabs" role="group" aria-label="Read status">
          <button
            aria-pressed={!unread}
            className={!unread ? "chosen" : ""}
            onClick={() => setUnread(false)}
          >
            All mail
          </button>
          <button
            aria-pressed={unread}
            className={unread ? "chosen" : ""}
            onClick={() => setUnread(true)}
          >
            Unread <span>{count(inFolder)}</span>
          </button>
        </div>
        <div className="rows" ref={rows}>
          {list.map((m, i) => (
            <div key={m.id}>
              {(!i || dayLabel(list[i - 1].receivedAt) !== dayLabel(m.receivedAt)) && (
                <div className="day">{dayLabel(m.receivedAt)}</div>
              )}
              <button
                className={
                  "mail-row" + (m.id === mail?.id ? " active" : "") + (m.unread ? " unread" : "")
                }
                aria-current={m.id === mail?.id}
                onClick={() => choose(m)}
              >
                <span className={"read-dot " + (m.unread ? "on" : "")} />
                <span className="row-data">
                  <span className="row-meta">
                    <b>{m.sender}</b>
                    <time>{time(m.receivedAt)}</time>
                  </span>
                  <strong>{m.subject}</strong>
                  <span className="row-preview">
                    <span>{preview(m)}</span>
                    <code
                      title="Stage 1 random forest confidence"
                      aria-label={
                        m.mlConfidence == null
                          ? "Confidence not reported"
                          : `${m.mlConfidence}% confidence`
                      }
                    >
                      {m.mlConfidence == null ? "—" : m.mlConfidence + "%"}
                    </code>
                  </span>
                </span>
              </button>
            </div>
          ))}
          {!list.length && (
            <div className="empty">
              <p role="status">
                {query
                  ? "No messages match your search."
                  : unread
                    ? "No unread messages in this view."
                    : "No messages in this view."}
              </p>
              {query ? (
                <button
                  className="empty-action"
                  onClick={() => {
                    setQuery("");
                    finder.current?.focus();
                  }}
                >
                  Clear search
                </button>
              ) : (
                unread && (
                  <button
                    className="empty-action"
                    onClick={() => {
                      setUnread(false);
                      finder.current?.focus();
                    }}
                  >
                    Show all mail
                  </button>
                )
              )}
            </div>
          )}
        </div>
        <footer className="keys">
          <kbd>J</kbd>
          <kbd>K</kbd> Navigate <span />
          <kbd>/</kbd> Search
        </footer>
      </section>
      {!embedded && (
        <div
          className="pane-divider"
          role="separator"
          tabIndex={0}
          aria-label="Inbox width"
          aria-controls="mail-queue"
          aria-orientation="vertical"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={split}
          title="Drag to resize. Double-click to reset."
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || !root.current) return;
            const styles = getComputedStyle(root.current);
            const minimumWidth = ["--rail-width", "--inbox-min", "--reader-min"].reduce(
              (width, name) => width + Number.parseFloat(styles.getPropertyValue(name)),
              0,
            );
            const space = root.current.clientWidth - minimumWidth;
            if (space <= 0) return;
            event.preventDefault();
            event.currentTarget.focus({ preventScroll: true });
            event.currentTarget.setPointerCapture(event.pointerId);
            drag.current = { x: event.clientX, split, space };
          }}
          onPointerMove={(event) => {
            const start = drag.current;
            if (start && event.currentTarget.hasPointerCapture(event.pointerId)) {
              setSplit(clampSplit(start.split + (100 * (event.clientX - start.x)) / start.space));
            }
          }}
          onLostPointerCapture={() => {
            drag.current = null;
            saveSplit(split);
          }}
          onDoubleClick={() => saveSplit(defaultSplit)}
          onKeyDown={(event) => {
            const targets = {
              ArrowLeft: clampSplit(split - 4),
              ArrowRight: clampSplit(split + 4),
              Home: 0,
              End: 100,
            };
            if (!(event.key in targets)) return;
            event.preventDefault();
            saveSplit(targets[event.key as keyof typeof targets]);
          }}
        />
      )}
      <section className="inspector">
        <div className="inspect-bar">
          <button
            className="mobile-icon"
            ref={backToQueue}
            aria-label="Back to queue"
            onClick={() => setPane("queue")}
          >
            <ArrowLeft />
          </button>
          <PanelRight size={15} />
          <span>Message inspector</span>
          <div className="inspect-tools">
            {mail && !publicView && (
              <Link to="/email/$id" params={{ id: mail.id }}>
                Details
              </Link>
            )}
            {mail && (
              <>
                <button
                  aria-label={mail.unread ? "Mark as read" : "Mark as unread"}
                  title={mail.unread ? "Mark as read" : "Mark as unread"}
                  onClick={toggleRead}
                >
                  {mail.unread ? <Mail /> : <Check />}
                </button>
                <i />
                {index >= 0 && (
                  <small>
                    {index + 1} of {list.length}
                  </small>
                )}
                <button
                  aria-label="Previous message"
                  disabled={!previousMail}
                  onClick={() => move(-1)}
                >
                  <ChevronLeft />
                </button>
                <button aria-label="Next message" disabled={!nextMail} onClick={() => move(1)}>
                  <ChevronRight />
                </button>
              </>
            )}
          </div>
        </div>
        {mail ? (
          <Inspector
            previewOnly={publicView || Boolean(auth.local && auth.isDemoMode)}
            sample={publicView || auth.isDemoMode}
            mail={mail}
            trace={trace}
            toggleTrace={() => setTrace(!trace)}
          />
        ) : (
          <div className="empty">No message to display.</div>
        )}
      </section>
    </Root>
  );
}
