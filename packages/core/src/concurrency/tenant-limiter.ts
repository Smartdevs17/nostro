/**
 * Per-tenant concurrency primitive (#240).
 *
 * The worker pool needs to stop one tenant's slow jobs from holding
 * every slot. This is the counter that the pool consults before
 * handing a slot to a job: a tenant's in-flight count may not exceed
 * `maxPerTenant`, which defaults to a fraction of the total pool.
 *
 * Pure data structure, no timers or I/O — the pool's event loop calls
 * `tryAcquire` to reserve a slot and `release` when the job finishes.
 * Thread-safety is not provided because node runs worker callbacks on
 * one event loop; porting this to a multi-threaded runtime would need
 * a mutex around the Map.
 */

export interface TenantLimiterOptions {
  /** Total pool size. */
  readonly poolSize: number
  /** Max in-flight jobs per tenant. If omitted, defaults to
   *  `max(1, floor(poolSize * defaultShare))` so a tenant can use at
   *  most that fraction of the pool before being throttled. */
  readonly maxPerTenant?: number
  /** Share of the pool allowed to a single tenant when
   *  `maxPerTenant` is not provided. Default 0.25. */
  readonly defaultShare?: number
}

export class TenantLimiter {
  readonly poolSize: number
  readonly maxPerTenant: number
  private inFlightTotal = 0
  private readonly inFlightByTenant = new Map<string, number>()

  constructor(opts: TenantLimiterOptions) {
    if (!Number.isInteger(opts.poolSize) || opts.poolSize < 1) {
      throw new Error('TenantLimiter: poolSize must be a positive integer')
    }
    this.poolSize = opts.poolSize

    if (opts.maxPerTenant !== undefined) {
      if (!Number.isInteger(opts.maxPerTenant) || opts.maxPerTenant < 1) {
        throw new Error('TenantLimiter: maxPerTenant must be a positive integer')
      }
      this.maxPerTenant = Math.min(opts.maxPerTenant, opts.poolSize)
    } else {
      const share = opts.defaultShare ?? 0.25
      if (!(share > 0 && share <= 1)) {
        throw new Error('TenantLimiter: defaultShare must be in (0, 1]')
      }
      this.maxPerTenant = Math.max(1, Math.floor(opts.poolSize * share))
    }
  }

  /** Try to reserve a slot for `tenantId`. Returns `true` on success,
   *  `false` when either the pool is full or this tenant's cap is
   *  already reached. Callers must call `release` for every `true`
   *  return. */
  tryAcquire(tenantId: string): boolean {
    if (this.inFlightTotal >= this.poolSize) return false
    const current = this.inFlightByTenant.get(tenantId) ?? 0
    if (current >= this.maxPerTenant) return false
    this.inFlightByTenant.set(tenantId, current + 1)
    this.inFlightTotal += 1
    return true
  }

  /** Release a previously acquired slot. Silently no-ops if the
   *  tenant has no in-flight jobs, so misuse cannot drive the counter
   *  negative. */
  release(tenantId: string): void {
    const current = this.inFlightByTenant.get(tenantId) ?? 0
    if (current <= 0) return
    if (current === 1) this.inFlightByTenant.delete(tenantId)
    else this.inFlightByTenant.set(tenantId, current - 1)
    this.inFlightTotal = Math.max(0, this.inFlightTotal - 1)
  }

  /** How many slots this tenant is currently holding. Exposed so a
   *  diagnostics endpoint can surface noisy neighbors to the operator. */
  inFlight(tenantId: string): number {
    return this.inFlightByTenant.get(tenantId) ?? 0
  }

  /** Total slots in use across all tenants. */
  totalInFlight(): number {
    return this.inFlightTotal
  }

  /** Slots still free in the pool. */
  available(): number {
    return this.poolSize - this.inFlightTotal
  }
}
