import { useState, type KeyboardEvent } from "react";
import { buckets, type Bucket } from "@/lib/triage";
import { ContainerScroll } from "@/components/ui/container-scroll-animation";
import "./interface-preview.css";

type PreviewMail = {
  bucket: Bucket;
  sender: string;
  address: string;
  subject: string;
  time: string;
  score: string;
  latency: string;
  body: string;
  summary: string;
  category: string;
  deadline?: string;
  action: boolean;
};

const messages: PreviewMail[] = [
  {
    bucket: "Urgent",
    sender: "Academic Office",
    address: "adcur@admin.iitd.ac.in",
    subject: "Course pre-registration deadline",
    time: "10:42",
    score: "RF 0.96 · 4.8ms",
    latency: "4.8ms",
    body: "Please confirm your spring semester course choices on the academic portal by 5 PM on 26 November. The portal closes at that time.",
    summary: "Confirm your course choices on the academic portal by 5 PM on 26 November.",
    category: "Registration",
    deadline: "26 Nov · 5 PM",
    action: true,
  },
  {
    bucket: "Academic",
    sender: "CS Lab, IIT Delhi",
    address: "cslab@cse.iitd.ac.in",
    subject: "Lab viva moved to Friday",
    time: "09:18",
    score: "RF 0.91 · 5.1ms",
    latency: "5.1ms",
    body: "The CS lab viva will take place on Friday, 27 November at 2 PM in Lab 2. Bring your lab notebook and arrive ten minutes early.",
    summary: "Bring your notebook to Lab 2 by 1:50 PM on Friday for the rescheduled viva.",
    category: "Coursework",
    deadline: "27 Nov · 1:50 PM",
    action: true,
  },
  {
    bucket: "Admin",
    sender: "Hindi Cell, IIT Delhi",
    address: "hindicell@admin.iitd.ac.in",
    subject: "हिंदी कार्यशाला के लिए पंजीकरण",
    time: "08:54",
    score: "Hindi · Routed",
    latency: "3.2ms",
    body: "हिंदी कार्यशाला में भाग लेने के लिए 28 नवंबर तक हिंदी प्रकोष्ठ को ईमेल भेजकर पंजीकरण करें।",
    summary: "Email the Hindi Cell by 28 November to register for the Hindi workshop.",
    category: "Workshop",
    deadline: "28 Nov",
    action: true,
  },
  {
    bucket: "Low Priority",
    sender: "Campus Bookshop",
    address: "offers@campusbookshop.example",
    subject: "Weekend stationery sale",
    time: "08:30",
    score: "RF 0.11 · Low",
    latency: "4.1ms",
    body: "Visit the campus bookshop this weekend for discounts on notebooks and stationery.",
    summary: "The bookshop is advertising a weekend sale. No reply is needed.",
    category: "Promotion",
    action: false,
  },
];
const unread: Record<Bucket, number> = { Urgent: 3, Academic: 7, Admin: 4, "Low Priority": 18 };

export function InterfacePreview() {
  const [selected, setSelected] = useState(0);
  const mail = messages[selected];
  const summarized = mail.bucket !== "Low Priority";
  function navigateQueue(event: KeyboardEvent<HTMLDivElement>) {
    const delta = { ArrowUp: -1, k: -1, ArrowDown: 1, j: 1 }[event.key];
    if (!delta || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    const next = (selected + delta + messages.length) % messages.length;
    setSelected(next);
    event.currentTarget.querySelectorAll("button")[next]?.focus({ preventScroll: true });
  }
  return (
    <section id="interface" aria-labelledby="interface-heading" data-nav-section>
      <ContainerScroll
        titleComponent={
          <>
            <p className="interface-kicker">Inside Mail Mind</p>
            <h2 id="interface-heading" className="text-4xl font-medium tracking-tight md:text-6xl">
              Your inbox, already triaged.
            </h2>
          </>
        }
      >
        <div className="interface-workspace">
          <aside className="interface-rail" aria-label="Sample inbox priority counts">
            <div className="interface-wordmark">Mail Mind</div>
            <p>Priority buckets</p>
            <ul>
              {buckets.map((bucket) => (
                <li key={bucket}>
                  <span>{bucket}</span>
                  <span>{unread[bucket]}</span>
                </li>
              ))}
            </ul>
            <div className="interface-status">
              <i aria-hidden="true" />
              Gemma 3 4B · Online
            </div>
          </aside>
          <div className="interface-queue">
            <header>
              <h3>Inbox</h3>
              <span>4 messages</span>
            </header>
            <div onKeyDown={navigateQueue} role="group" aria-label="Sample campus emails">
              {messages.map((item, i) => (
                <button
                  type="button"
                  key={item.address}
                  aria-pressed={i === selected}
                  aria-controls="interface-inspector"
                  onClick={() => setSelected(i)}
                >
                  <span className="interface-sender">{item.sender}</span>
                  <time>{item.time}</time>
                  <strong lang={item.bucket === "Admin" ? "hi" : undefined}>{item.subject}</strong>
                  <code>{item.score}</code>
                </button>
              ))}
            </div>
          </div>
          <article
            id="interface-inspector"
            aria-label="Selected email"
            aria-live="polite"
            aria-atomic="true"
          >
            <div className="interface-original">
              <span className="interface-priority">{mail.bucket}</span>
              <h3 lang={mail.bucket === "Admin" ? "hi" : undefined}>{mail.subject}</h3>
              <div className="interface-byline">
                <strong>{mail.sender}</strong>
                <span>{mail.address}</span>
              </div>
              <p lang={mail.bucket === "Admin" ? "hi" : undefined}>{mail.body}</p>
            </div>
            <div className="interface-summary">
              <header>
                <h4>Summary</h4>
                <code>{summarized ? "Stage 2" : "Stage 1 only"}</code>
              </header>
              <p>{mail.summary}</p>
              <dl>
                {[
                  ["Category", mail.category],
                  ["Deadline", mail.deadline ?? "None"],
                  ["Action required", mail.action ? "Yes" : "No"],
                ].map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
              <footer>
                Stage 1: {mail.latency} · Stage 2: {summarized ? "Custom Gemma 3 4B" : "Skipped"}
              </footer>
            </div>
          </article>
        </div>
      </ContainerScroll>
    </section>
  );
}
