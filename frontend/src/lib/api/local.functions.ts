import { createServerFn } from "@tanstack/react-start";
import { localRequest } from "./local-request.server";
import { z } from "zod";
import type { UserPreferences } from "@/hooks/useAuth";
import type { Email } from "@/lib/mock-data";

const uuid = z.string().regex(/^[a-f0-9]{64}$/);
const message = z.string().min(1).max(256);
const length = z.union([z.literal(1), z.literal(2), z.literal(3)]);

const request = z.discriminatedUnion("action", [
  z.object({ action: z.literal("accounts") }),
  z.object({ action: z.literal("mail"), account: uuid }),
  z.object({
    action: z.literal("sync"),
    account: uuid,
    password: z.string().min(1),
    mode: z.enum(["latest_count", "since_last"]),
    skipCount: z.number().int().nonnegative(),
    count: z.number().int(),
    length,
  }),
  z.object({
    action: z.literal("summary"),
    account: uuid,
    id: message,
    length,
    retry: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("mutate"),
    account: uuid,
    kind: z.enum([
      "read",
      "category",
      "archive",
      "archive-all",
      "recover-all",
      "reset",
      "preferences",
    ]),
    id: message.optional(),
    value: z.union([z.boolean(), z.string(), z.record(z.unknown())]).optional(),
  }),
]);

export type LocalAccount = { id: string; email: string; connected: boolean };
export type ModelStatus = "ready" | "loading" | "unavailable";
type LocalResult = {
  accounts?: LocalAccount[];
  lastUid?: number;
  emails?: Email[];
  preferences?: Partial<UserPreferences>;
  model?: ModelStatus;
  count?: number;
  error?: string;
};

export const localMailFn = createServerFn({ method: "POST" })
  .inputValidator(request)
  .handler(async ({ data }): Promise<LocalResult> => {
    const path = "account" in data ? `/accounts/${data.account}/${data.action}` : "/accounts";
    const body = data.action === "accounts" || data.action === "mail" ? undefined :
      data.action === "mutate" ? { action: data.kind, id: data.id, value: data.value } : data;
    return localRequest(path, body);
  });
