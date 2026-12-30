import { z } from "zod";
import {
  LIVE_HR_MAX,
  LIVE_HR_MIN,
  LIVE_MAX_MINUTES_PER_CALL,
  LIVE_RESP_MAX,
  LIVE_RESP_MIN,
  LIVE_RMSSD_MAX,
  LIVE_RMSSD_MIN,
  SETTINGS_LIMITS,
} from "./constants";

export function isValidTimeZone(timeZone: string): boolean {
  if (timeZone.length === 0) return false;
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
    return true;
  } catch {
    return false;
  }
}

const timeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:MM");

export const settingsSchema = z.strictObject({
  timeZone: z
    .string()
    .refine(isValidTimeZone, { message: "Invalid time zone" })
    .nullable(),
  workDays: z
    .array(z.number().int().min(1).max(7))
    .refine((days) => new Set(days).size === days.length, {
      message: "Duplicate weekday",
    }),
  workStart: timeOfDaySchema,
  workEnd: timeOfDaySchema,
  sleepNeedMin: z
    .number()
    .int()
    .min(SETTINGS_LIMITS.sleepNeedMin.min)
    .max(SETTINGS_LIMITS.sleepNeedMin.max),
  baseBlockMin: z
    .number()
    .int()
    .min(SETTINGS_LIMITS.baseBlockMin.min)
    .max(SETTINGS_LIMITS.baseBlockMin.max),
  nudgesEnabled: z.boolean(),
  autoDetect: z.boolean(),
  maxNudgesPerDay: z
    .number()
    .int()
    .min(SETTINGS_LIMITS.maxNudgesPerDay.min)
    .max(SETTINGS_LIMITS.maxNudgesPerDay.max),
  pausedUntil: z.number().int().nonnegative().nullable(),
});

export const settingsPatchSchema = settingsSchema.partial();

export const emptyBodySchema = z.strictObject({});

export const blockStartSchema = z.strictObject({
  targetMin: z.number().int().min(20).max(90).optional(),
  expectedSpanId: z.string().nullable(),
});

export const breakStartSchema = z.strictObject({
  plannedMin: z.number().int().min(5).max(30).optional(),
  expectedSpanId: z.string().nullable(),
  expectedEpisode: z.string().optional(),
});

export const checkinSchema = z.strictObject({
  id: z.uuid(),
  focus: z.number().int().min(1).max(5),
  spanId: z.string().optional(),
});

export const liveMinuteSchema = z.strictObject({
  minute: z.number().int(),
  hr: z.number().min(LIVE_HR_MIN).max(LIVE_HR_MAX),
  rmssd: z
    .number()
    .min(LIVE_RMSSD_MIN)
    .max(LIVE_RMSSD_MAX)
    .nullable(),
  resp: z.number().min(LIVE_RESP_MIN).max(LIVE_RESP_MAX).nullable(),
});

export const liveSchema = z.strictObject({
  minutes: z
    .array(liveMinuteSchema)
    .max(LIVE_MAX_MINUTES_PER_CALL),
});

export const pushSubscribeSchema = z.strictObject({
  endpoint: z.url(),
  keys: z.strictObject({
    p256dh: z.string().min(1),
    auth: z.string().min(1),
  }),
  label: z.string(),
});

export const nudgeActionSchema = z.strictObject({
  action: z.enum(["taken", "snoozed", "flow", "dismissed"]),
});

export const deleteDataSchema = z.strictObject({
  confirm: z.literal("delete my data"),
});

export type SettingsPatch = z.infer<typeof settingsPatchSchema>;
