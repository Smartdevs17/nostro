/**
 * Schedule validation + quarantine primitive (#239).
 *
 * Submitted-time validation for new schedules so a malformed one is
 * rejected at the API boundary rather than the first tick. Also
 * exposes a quarantine counter the scheduler can use to contain a
 * schedule whose handler keeps panicking.
 *
 * Pure functions, no I/O — the store layer calls these before it
 * persists a schedule and consults `shouldQuarantine` between fires.
 */

import type { NewSchedule, ScheduleCadence } from '../model/index.js'

/** Fail fast threshold — see `shouldQuarantine`. */
export const DEFAULT_QUARANTINE_AFTER = 10

export interface ScheduleValidationError {
  readonly field: string
  readonly reason: string
}

/**
 * Validate a NewSchedule. Returns [] when the schedule is admissible,
 * or one or more {field, reason} records explaining every refusal.
 * Callers should reject the whole schedule when the returned list is
 * non-empty so the client gets the full picture, not just the first
 * error.
 */
export function validateSchedule(s: NewSchedule): ScheduleValidationError[] {
  const errors: ScheduleValidationError[] = []

  if (!s.tenantId || s.tenantId.trim() === '') {
    errors.push({ field: 'tenantId', reason: 'must be a non-empty string' })
  }
  if (!s.referencePattern || s.referencePattern.trim() === '') {
    errors.push({ field: 'referencePattern', reason: 'must be a non-empty string' })
  }
  if (!s.account || s.account.trim() === '') {
    errors.push({ field: 'account', reason: 'must be a non-empty string' })
  }
  if (!s.startAt || Number.isNaN(s.startAt.getTime())) {
    errors.push({ field: 'startAt', reason: 'must be a valid Date' })
  } else if (s.endAt && !Number.isNaN(s.endAt.getTime()) && s.endAt <= s.startAt) {
    errors.push({ field: 'endAt', reason: 'must be strictly after startAt' })
  }
  if (s.endAt && Number.isNaN(s.endAt.getTime())) {
    errors.push({ field: 'endAt', reason: 'must be a valid Date or null' })
  }
  errors.push(...validateCadence(s.cadence))

  return errors
}

export function validateCadence(c: ScheduleCadence): ScheduleValidationError[] {
  if (c.type === 'daily') return []
  if (c.type === 'weekly') {
    if (!Number.isInteger(c.dayOfWeek) || c.dayOfWeek < 0 || c.dayOfWeek > 6) {
      return [{ field: 'cadence.dayOfWeek', reason: 'must be an integer in [0, 6]' }]
    }
    return []
  }
  if (c.type === 'monthly') {
    if (!Number.isInteger(c.dayOfMonth) || c.dayOfMonth < 1 || c.dayOfMonth > 28) {
      return [
        {
          field: 'cadence.dayOfMonth',
          reason: 'must be an integer in [1, 28] so every month has one',
        },
      ]
    }
    return []
  }
  return [{ field: 'cadence.type', reason: 'unknown cadence type' }]
}

/**
 * Returns `true` when a schedule has failed `limit` consecutive fires
 * in a row and should be quarantined — stopped from firing so its
 * repeated panics don't wedge the tick loop. Reset the counter to 0
 * after a successful fire; a flake should not push it toward quarantine.
 */
export function shouldQuarantine(
  consecutiveFailures: number,
  limit: number = DEFAULT_QUARANTINE_AFTER,
): boolean {
  return consecutiveFailures >= limit
}
