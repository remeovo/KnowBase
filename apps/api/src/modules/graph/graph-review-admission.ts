type Release = () => void;

interface WaitingReview {
  expiresAt: number;
  cancel(): void;
  admit(): void;
  expire(): void;
}

const activeLimit = 8;
const waitingLimit = 8;
const waitMs = 500;

export class GraphReviewAdmission {
  private active = 0;
  private readonly waiting = new Set<WaitingReview>();
  private readonly counts = { admitted: 0, queueFull: 0, queueExpired: 0 };

  snapshot() {
    return { ...this.counts };
  }

  async acquire(signal: AbortSignal): Promise<Release | undefined> {
    if (signal.aborted) return;
    if (this.active < activeLimit) return this.reserve();
    if (this.waiting.size >= waitingLimit) {
      this.counts.queueFull++;
      return;
    }
    return new Promise((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', entry.cancel);
        this.waiting.delete(entry);
      };
      const entry: WaitingReview = {
        expiresAt: performance.now() + waitMs,
        cancel: () => {
          finish();
          resolve(undefined);
        },
        admit: () => {
          finish();
          resolve(this.reserve());
        },
        expire: () => {
          this.counts.queueExpired++;
          entry.cancel();
        },
      };
      const timer = setTimeout(entry.expire, waitMs);
      signal.addEventListener('abort', entry.cancel, { once: true });
      this.waiting.add(entry);
    });
  }

  private reserve(): Release {
    this.active++;
    this.counts.admitted++;
    return () => {
      this.active--;
      for (const entry of this.waiting) {
        if (entry.expiresAt <= performance.now()) {
          entry.expire();
          continue;
        }
        entry.admit();
        break;
      }
    };
  }
}
