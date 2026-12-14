import type { CronTrigger, DaemonProfile } from "../profiles/schema.js";

function parseStrictInt(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function normalizeFieldValue(
  num: number,
  minBound: number,
  maxBound: number,
  allowSevenAsZero: boolean,
): number | null {
  if (allowSevenAsZero && num === 7) {
    return 0;
  }
  if (num < minBound || num > maxBound) {
    return null;
  }
  return num;
}

function matchField(
  expr: string,
  value: number,
  minBound: number,
  maxBound: number,
  allowSevenAsZero = false,
): boolean {
  const trimmed = expr.trim();
  if (!trimmed) {
    return false;
  }

  const parts = trimmed.split(",");
  let matched = false;

  for (const rawPart of parts) {
    const part = rawPart.trim();
    if (!part) {
      return false;
    }

    const slashSegments = part.split("/");
    if (slashSegments.length > 2) {
      return false;
    }
    const rangeExpr = slashSegments[0]?.trim() ?? "";
    const stepRaw = slashSegments[1]?.trim();
    let step = 1;
    if (stepRaw !== undefined) {
      const parsedStep = parseStrictInt(stepRaw);
      if (parsedStep === null || parsedStep <= 0) {
        return false;
      }
      step = parsedStep;
    }

    if (rangeExpr === "*") {
      if ((value - minBound) % step === 0) {
        matched = true;
      }
      continue;
    }

    if (rangeExpr.includes("-")) {
      const bounds = rangeExpr.split("-");
      if (bounds.length !== 2) {
        return false;
      }
      const rawStart = parseStrictInt(bounds[0] ?? "");
      const rawEnd = parseStrictInt(bounds[1] ?? "");
      if (rawStart === null || rawEnd === null) {
        return false;
      }
      if (allowSevenAsZero && rawEnd === 7) {
        if (rawStart < 0 || rawStart > 7 || rawStart > rawEnd) {
          return false;
        }
        const effectiveValue = value === 0 ? 7 : value;
        if (
          (value >= rawStart &&
            value <= 6 &&
            (value - rawStart) % step === 0) ||
          (value === 0 &&
            effectiveValue >= rawStart &&
            (effectiveValue - rawStart) % step === 0)
        ) {
          matched = true;
        }
        continue;
      }

      const start = normalizeFieldValue(
        rawStart,
        minBound,
        maxBound,
        allowSevenAsZero,
      );
      const end = normalizeFieldValue(
        rawEnd,
        minBound,
        maxBound,
        allowSevenAsZero,
      );
      if (start === null || end === null || start > end) {
        return false;
      }
      if (value >= start && value <= end && (value - start) % step === 0) {
        matched = true;
      }
      continue;
    }

    if (stepRaw !== undefined) {
      return false;
    }

    const rawNum = parseStrictInt(rangeExpr);
    if (rawNum === null) {
      return false;
    }
    const normalized = normalizeFieldValue(
      rawNum,
      minBound,
      maxBound,
      allowSevenAsZero,
    );
    if (normalized === null) {
      return false;
    }
    if (normalized === value) {
      matched = true;
    }
  }

  return matched;
}

/** Evaluates a standard 5-field cron expression (`min hour dom month dow`) against `date`. */
export function matchesCronExpression(expr: string, date: Date): boolean {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) {
    return false;
  }
  const [min, hour, dom, month, dow] = fields as [
    string,
    string,
    string,
    string,
    string,
  ];
  return (
    matchField(min, date.getMinutes(), 0, 59) &&
    matchField(hour, date.getHours(), 0, 23) &&
    matchField(dom, date.getDate(), 1, 31) &&
    matchField(month, date.getMonth() + 1, 1, 12) &&
    matchField(dow, date.getDay(), 0, 6, true)
  );
}

export type CronScheduleRule = {
  id: string;
  schedule: string;
  enabled?: boolean;
  maxRunsPerWeek?: number;
};

export type ScheduledCronJob = CronScheduleRule & {
  profile?: DaemonProfile;
  onFire: (firedAt: Date) => Promise<void> | void;
};

export type CronLoopHandle = {
  stop: () => void;
};

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function formatMinuteKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function computeIsoWeekKey(date: Date): string {
  const d = new Date(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()),
  );
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(
    ((d.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7,
  );
  return `${d.getUTCFullYear()}-W${weekNo}`;
}

/**
 * Deduplicated minute-granularity cron scheduler supporting both `.hooman/profiles/*.json`
 * `cronTriggers` and pluggable external cron jobs (e.g. workflow `scheduleCron` entries).
 */
export class CronTriggerScheduler {
  private readonly weeklyCounts = new Map<
    string,
    { weekKey: string; count: number }
  >();
  private readonly lastFiredMinute = new Map<string, string>();
  private readonly jobs = new Map<string, ScheduledCronJob>();

  public constructor(initialJobs: readonly ScheduledCronJob[] = []) {
    for (const job of initialJobs) {
      this.registerJob(job);
    }
  }

  public registerJob(job: ScheduledCronJob): void {
    this.jobs.set(job.id, job);
  }

  public unregisterJob(jobId: string): boolean {
    return this.jobs.delete(jobId);
  }

  public get registeredJobCount(): number {
    return this.jobs.size;
  }

  /**
   * Convenience helper registering all enabled `cronTriggers` across `profiles`.
   */
  public registerProfileTriggers(
    profiles: readonly DaemonProfile[],
    onTrigger: (params: {
      profile: DaemonProfile;
      trigger: CronTrigger;
      firedAt: Date;
    }) => Promise<void> | void,
  ): number {
    let count = 0;
    for (const profile of profiles) {
      for (const trigger of profile.cronTriggers ?? []) {
        if (trigger.enabled === false) {
          continue;
        }
        const jobId = `profile:${profile.id}:${trigger.id}`;
        this.registerJob({
          id: jobId,
          schedule: trigger.schedule,
          enabled: trigger.enabled ?? true,
          ...(trigger.maxRunsPerWeek !== undefined
            ? { maxRunsPerWeek: trigger.maxRunsPerWeek }
            : {}),
          profile,
          onFire: (firedAt) => onTrigger({ profile, trigger, firedAt }),
        });
        count += 1;
      }
    }
    return count;
  }

  /**
   * Checks whether `trigger` should fire at `date`, enforcing:
   * 1. `enabled !== false`
   * 2. 5-field cron schedule match
   * 3. Per-minute deduplication (never fires twice for the same trigger within one clock minute)
   * 4. Optional `maxRunsPerWeek` hard cap
   */
  public shouldRun(
    trigger: CronScheduleRule,
    date: Date = new Date(),
    scopeKey?: string,
  ): boolean {
    if (trigger.enabled === false) {
      return false;
    }
    if (!matchesCronExpression(trigger.schedule, date)) {
      return false;
    }

    const key = scopeKey ? `${scopeKey}:${trigger.id}` : trigger.id;
    const minuteKey = formatMinuteKey(date);
    if (this.lastFiredMinute.get(key) === minuteKey) {
      return false;
    }

    if (trigger.maxRunsPerWeek !== undefined) {
      const weekKey = computeIsoWeekKey(date);
      const record = this.weeklyCounts.get(key);
      if (
        record &&
        record.weekKey === weekKey &&
        record.count >= trigger.maxRunsPerWeek
      ) {
        return false;
      }
      const nextCount =
        record && record.weekKey === weekKey ? record.count + 1 : 1;
      this.weeklyCounts.set(key, { weekKey, count: nextCount });
    }

    this.lastFiredMinute.set(key, minuteKey);
    return true;
  }

  /**
   * Evaluates all registered cron jobs against `now` and invokes matching handlers.
   * Returns the IDs of jobs that fired on this tick.
   */
  public async tick(
    now: Date = new Date(),
    onError?: (jobId: string, error: unknown) => void,
  ): Promise<string[]> {
    const fired: string[] = [];
    for (const job of this.jobs.values()) {
      if (!this.shouldRun(job, now)) {
        continue;
      }
      fired.push(job.id);
      try {
        await job.onFire(now);
      } catch (error) {
        onError?.(job.id, error);
      }
    }
    return fired;
  }

  /**
   * Starts a deduplicated polling loop (default 15s so no clock minute is skipped
   * while per-minute deduplication guarantees at-most-once firing per minute).
   */
  public start(options?: {
    intervalMs?: number;
    onError?: (jobId: string, error: unknown) => void;
  }): CronLoopHandle {
    const intervalMs = Math.max(250, options?.intervalMs ?? 15_000);
    let ticking = false;
    const timer = setInterval(() => {
      if (ticking) {
        return;
      }
      ticking = true;
      void this.tick(new Date(), options?.onError).finally(() => {
        ticking = false;
      });
    }, intervalMs);
    timer.unref?.();

    return {
      stop: () => {
        clearInterval(timer);
      },
    };
  }
}
