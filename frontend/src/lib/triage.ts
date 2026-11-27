import { emails, type Email } from "./mock-data";

export const buckets = ["Urgent", "Academic", "Admin", "Low Priority"] as const;
export type Bucket = (typeof buckets)[number];
export type Message = Email;
/** Sentence-case display label; the bucket value itself stays unchanged. */
export const bucketLabel = (b: Bucket) => (b === "Low Priority" ? "Low priority" : b);

export function bucketOf(mail: Message): Bucket {
  if (mail.kind === "admin") return "Admin";
  if (mail.category === "low_priority") return "Low Priority";
  if (mail.priorityScore >= 95 || mail.kind === "exam") return "Urgent";
  return "Academic";
}

const sampleSubjects = [
  "Final project submission guidelines",
  "Assignment 3 deadline extended",
  "Elective registration closes soon",
  "Summer research internship applications",
  "Guest seminar on agentic AI",
  "Final placement briefing",
  "Hostel water supply maintenance",
  "Robotics design competition",
  "Morning mindfulness session",
  "Pre-fest auditions are open",
];

export const sampleMail: Message[] = emails.map((mail, i) => {
  const first = i === 0;
  const received = new Date();
  received.setDate(new Date().getDate() - Math.floor(i / 4));
  received.setHours(10 - (i % 4), [42, 18, 54, 30][i % 4]);
  const due = new Date(received);
  due.setDate(due.getDate() + 2);
  due.setHours(23, 59, 0, 0);
  return {
    ...mail,
    receivedAt: received.toISOString(),
    subject: sampleSubjects[i],
    mlConfidence: [98, 96, 94, 91, 89, 97, 92, 87, 93, 95][i],
    trace: { regex: first ? "submission" : undefined, latency: 4 + (i % 3), throughput: 38.4 + i },
    ...(first
      ? {
          sender: "Dr. Meera Sharma",
          senderEmail: "meera.sharma@cse.iitd.ac.in",
          bodySnippet:
            "Dear students,\n\nPlease submit your final project report and source code for CS301 through the course portal. Include your team number and project title on the cover page.\n\nThe portal closes at 11:59 PM on " +
            due.toLocaleDateString("en-US", { month: "long", day: "numeric" }) +
            ". Please check that your submission is complete before the deadline.\n\nBest regards,\nDr. Meera Sharma",
          actions: [
            "Upload the project report and source code to the course portal.",
            "Include your team number and project title on the cover page.",
          ],
          extractedDates: [{ date: due.toISOString(), label: "Final project submission" }],
        }
      : {}),
  };
});

export function preview(mail: Message) {
  return mail.bodySnippet
    .replace(/^[^\n]{1,60},\s*\n+/, "")
    .replace(/\s+/g, " ")
    .trim();
}
