import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { classifyAndSummarizeEmailFn } from "@/lib/api/webmail.functions";
import type { Email } from "@/lib/mock-data";
import { SUMMARY_LABELS, summaryLength } from "@/lib/summary-length";
import { toast } from "sonner";

export function EmailSummary({ mail }: { mail: Email }) {
  const { user, local, isDemoMode } = useAuth();
  const key = JSON.stringify([user?.uid, mail.id]);
  if (local && isDemoMode) return <p className="summary-text">{mail.summary}</p>;
  if (local) return <LocalSummary key={key} mail={mail} />;
  return <SummaryReader key={key} mail={mail} />;
}

function SummaryReader({ mail }: { mail: Email }) {
  const { preferences, savePreferences, cacheSummary } = useAuth();
  const length = summaryLength(preferences.summaryLength);
  const { id, subject, bodySnippet, sender, receivedAt } = mail;
  const fallback = mail.tags?.some((tag) =>
    ["Summary unavailable", "Fallback Keyword", "Error"].includes(tag),
  );
  const cached =
    mail.summariesByLength?.[length] ||
    (!fallback && length === (mail.summaryLength ?? 2) ? mail.summary : "");
  const [lastSummary, setLastSummary] = useState(mail.summary);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    if (cached) {
      setLastSummary(cached);
      return;
    }
    let current = true;
    async function generate() {
      try {
        const result = await classifyAndSummarizeEmailFn({
          data: {
            subject,
            sender,
            body: bodySnippet,
            receivedAt,
            summaryLength: length,
            summaryOnly: true,
          },
        });
        if (!current) return;
        if (
          !result.success ||
          result.error ||
          result.summaryLength !== length ||
          !result.summary?.trim()
        ) {
          throw new Error("Summary unavailable");
        }
        setLastSummary(result.summary);
        await cacheSummary(id, length, result.summary);
      } catch {
        if (current) setFailed(true);
      }
    }
    void generate();
    return () => {
      current = false;
    };
  }, [cached, length, id, subject, sender, bodySnippet, receivedAt, cacheSummary]);

  return (
    <div>
      <LengthSelector length={length} onChange={savePreferences} />
      <p className="summary-text">{cached || lastSummary}</p>
      {!cached && (
        <small role="status">
          {failed ? "Couldn’t update this summary." : "Updating summary…"}
        </small>
      )}
    </div>
  );
}

function LocalSummary({ mail }: { mail: Email }) {
  const { local, preferences, savePreferences } = useAuth();
  const length = summaryLength(preferences.summaryLength);
  const cached =
    mail.summariesByLength?.[length] || (length === (mail.summaryLength ?? 2) ? mail.summary : "");
  const entry = mail.summaryStates?.[length];
  const [lastSummary, setLastSummary] = useState(mail.summary);
  const [requestFailed, setRequestFailed] = useState(false);
  const request = local?.requestLocalSummary;
  const id = mail.id;
  useEffect(() => {
    if (cached) setLastSummary(cached);
  }, [cached]);
  useEffect(() => {
    let current = true;
    setRequestFailed(false);
    if (!cached)
      void request?.(id, length).catch(() => {
        if (current) setRequestFailed(true);
      });
    return () => {
      current = false;
    };
  }, [cached, request, id, length]);
  const failed = entry?.state === "unavailable" || requestFailed;
  const status = failed
    ? entry?.error || "Could not update this summary."
    : local?.model === "unavailable"
      ? "Local Gemma unavailable."
      : local?.model === "loading"
        ? "Loading local Gemma…"
        : entry?.state === "generating"
          ? "Generating summary…"
          : "Summary queued.";
  return (
    <div>
      <LengthSelector length={length} onChange={savePreferences} />
      {(cached || lastSummary) && <p className="summary-text">{cached || lastSummary}</p>}
      {!cached && <small role="status">{status}</small>}
      {!cached && failed && local?.model === "ready" && (
        <button
          type="button"
          className="ml-2 text-sm underline"
          onClick={() => void request?.(id, length, true).catch(() => setRequestFailed(true))}
        >
          Retry summary
        </button>
      )}
    </div>
  );
}

function LengthSelector({
  length,
  onChange,
}: {
  length: number;
  onChange: (prefs: { summaryLength: number }) => Promise<void>;
}) {
  return (
    <select
      aria-label="Summary length"
      value={length}
      onChange={(event) => {
        void onChange({ summaryLength: summaryLength(Number(event.target.value)) }).catch(() =>
          toast.error("Could not save your summary length."),
        );
      }}
    >
      {Object.entries(SUMMARY_LABELS).map(([value, label]) => (
        <option key={value} value={value}>
          {label}
        </option>
      ))}
    </select>
  );
}
