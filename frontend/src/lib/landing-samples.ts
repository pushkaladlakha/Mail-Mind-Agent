import type { Message } from "./triage";

/**
 * Four believable campus messages for the landing page. The hero inbox preview and the
 * "How it works" stage cards both read from this list, so selecting one updates both.
 * Times are relative to today so the preview always groups them under "Today".
 */
function at(daysFromNow: number, hours: number, minutes: number) {
  const d = new Date();
  d.setDate(d.getDate() + daysFromNow);
  d.setHours(hours, minutes, 0, 0);
  return d.toISOString();
}

export interface StageTrace {
  /** Stage 1 output in plain words. */
  prediction: "Important" | "Low priority";
  /** One-sentence Stage 2 summary. */
  summary: string;
  /** Stage 2 category, one of the model's five. */
  category: "Academic" | "Admin" | "Deadline" | "Event" | "Other";
}

export type LandingMessage = Message & { stage: StageTrace };

export const landingMessages: LandingMessage[] = [
  {
    id: "lp-project",
    sender: "Dr. Meera Sharma",
    senderEmail: "meera.sharma@cse.iitd.ac.in",
    subject: "Final project submission guidelines",
    bodySnippet:
      "Dear students,\n\nPlease submit your final project report and source code for CS301 through the course portal. Include your team number and project title on the cover page.\n\nThe portal closes at 11:59 PM on the due date. Late submissions will not be accepted.\n\nBest regards,\nDr. Meera Sharma",
    receivedAt: at(0, 10, 42),
    category: "important",
    kind: "exam",
    summary: "Submit the CS301 report and code on the portal before it closes.",
    actionRequired: true,
    extractedDates: [{ date: at(2, 23, 59), label: "CS301 final project due", allDay: true }],
    tags: ["CS301"],
    unread: true,
    priorityScore: 98,
    mlConfidence: 98,
    trace: { regex: "submission", latency: 4, throughput: 38.4 },
    stage: {
      prediction: "Important",
      summary: "Submit the CS301 report and code on the portal before it closes.",
      category: "Deadline",
    },
  },
  {
    id: "lp-placement",
    sender: "Training & Placement Cell",
    senderEmail: "tnp@admin.iitd.ac.in",
    subject: "Interview shortlist: software engineering roles",
    bodySnippet:
      "Dear candidates,\n\nThe shortlist for this week's software engineering interviews is attached. Shortlisted students must confirm their slot on the placement portal by 6:00 PM tomorrow.\n\nInterviews run in LHC 108. Carry your institute ID and two copies of your resume.\n\nTraining & Placement Cell",
    receivedAt: at(0, 9, 18),
    category: "important",
    kind: "academic",
    summary: "If shortlisted, confirm your interview slot on the portal by tomorrow evening.",
    actionRequired: true,
    extractedDates: [{ date: at(1, 23, 59), label: "Confirm interview slot", allDay: true }],
    tags: ["Placement"],
    unread: true,
    priorityScore: 94,
    mlConfidence: 94,
    trace: { regex: "shortlist", latency: 5, throughput: 41.2 },
    stage: {
      prediction: "Important",
      summary: "If shortlisted, confirm your interview slot on the portal by tomorrow evening.",
      category: "Deadline",
    },
  },
  {
    id: "lp-hostel",
    sender: "Hostel Office, Nilgiri",
    senderEmail: "nilgiri.office@iitd.ac.in",
    subject: "Water supply off on Saturday morning",
    bodySnippet:
      "Dear residents,\n\nWater supply to all wings will be off from 7:00 AM to 11:00 AM on Saturday for tank cleaning. Please store water the night before.\n\nHostel Office",
    receivedAt: at(0, 8, 54),
    category: "important",
    kind: "admin",
    summary: "No water from 7 to 11 AM on Saturday; store some the night before.",
    actionRequired: true,
    extractedDates: [{ date: at(3, 23, 59), label: "Water supply off, 7–11 AM", allDay: true }],
    tags: ["Hostel"],
    unread: false,
    priorityScore: 72,
    mlConfidence: 72,
    trace: { regex: undefined, latency: 5, throughput: 36.9 },
    stage: {
      prediction: "Important",
      summary: "No water from 7 to 11 AM on Saturday; store some the night before.",
      category: "Admin",
    },
  },
  {
    id: "lp-club",
    sender: "Photography Club",
    senderEmail: "photoclub@students.iitd.ac.in",
    subject: "This month at the Photography Club",
    bodySnippet:
      "Hi everyone,\n\nThis month: a night walk around the campus lakes, a portrait lighting session, and the results of the monsoon photo contest. All members welcome; no sign-up needed.\n\nSee you there,\nPhotography Club",
    receivedAt: at(0, 7, 30),
    category: "low_priority",
    kind: "newsletter",
    summary: "Optional club events this month. Nothing to act on.",
    actionRequired: false,
    extractedDates: [],
    tags: ["Club"],
    unread: false,
    priorityScore: 18,
    mlConfidence: 91,
    trace: { regex: undefined, latency: 4, throughput: 39.7 },
    stage: {
      prediction: "Low priority",
      summary: "Optional club events this month. Nothing to act on.",
      category: "Event",
    },
  },
];
