import { Job } from "sidequest";
import { child } from "../../logger";
import { enqueueJob } from "../queue";
import { lumaCalendarIds, msUntilLumaSync } from "@shared/luma-events";
import type { SyncLumaEventsReport } from "../../luma-events-sync";

const log = child({ module: "job:luma-events-sync" });

export const LUMA_EVENTS_SYNC_JOB = "luma_events_sync";

async function reschedule(): Promise<void> {
  const delayMs = msUntilLumaSync();
  try {
    await enqueueJob(LUMA_EVENTS_SYNC_JOB, {}, { delayMs, uniqueKey: LUMA_EVENTS_SYNC_JOB, uniqueWithArgs: false });
    log.info({ delayMs }, "[luma-events-sync] next sync queued");
  } catch (err) {
    log.warn({ err }, "[luma-events-sync] reschedule failed");
  }
}

async function runSync(): Promise<SyncLumaEventsReport> {
  const { syncLumaEvents } = await import("../../luma-events-sync");
  return syncLumaEvents();
}

/** Daily pull at 00:15 America/New_York. Needs LUMA_CALENDAR_API_IDS. */
export class LumaEventsSyncJob extends Job {
  async run(): Promise<{ ok: boolean; skipped?: boolean }> {
    try {
      if (lumaCalendarIds().length === 0) {
        log.warn("[LumaEventsSyncJob] LUMA_CALENDAR_API_IDS is not set — skipping sync");
        return { ok: true, skipped: true };
      }
      log.info(await runSync(), "[LumaEventsSyncJob] done");
    } catch (err) {
      log.error({ err }, "[LumaEventsSyncJob] failed");
    } finally {
      await reschedule();
    }
    return { ok: true };
  }
}

export async function scheduleLumaEventsSync(): Promise<void> {
  await reschedule();
}
