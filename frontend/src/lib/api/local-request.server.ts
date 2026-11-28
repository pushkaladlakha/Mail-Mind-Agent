import { getRequest } from "@tanstack/react-start/server";
import { localMode } from "@/lib/local-mode";

export async function localRequest(path: string, body?: unknown) {
  const apiKey = process.env.MAILMIND_LOCAL_API_KEY;
  const headers = getRequest().headers;
  if (
    !localMode ||
    !apiKey ||
    headers.get("host") !== "127.0.0.1:8080" ||
    (headers.has("origin") && headers.get("origin") !== "http://127.0.0.1:8080") ||
    headers.get("sec-fetch-site") === "cross-site"
  ) {
    return { error: "Local mailbox is only available from its loopback app." };
  }
  try {
    const res = await fetch("http://127.0.0.1:8765" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
    });
    const result = await res.json();
    return res.ok
      ? result
      : { error: typeof result.detail === "string" ? result.detail : "Local request failed." };
  } catch {
    return { error: "The local mailbox service is unavailable." };
  }
}
