export interface ConversationTurn {
  original: string;
  translated: string;
  timestamp: number;
}

/**
 * Sliding window conversation history with TTL expiration.
 */
export class ConversationHistory {
  private turns: ConversationTurn[] = [];

  constructor(
    private readonly maxTurns = 6,
    private readonly ttlMs = 2 * 60 * 1000,
  ) {}

  public getActive(now = Date.now()): ConversationTurn[] {
    this.turns = this.turns.filter((turn) => now - turn.timestamp <= this.ttlMs);
    return this.turns;
  }

  public push(original: string, translated: string, now = Date.now()): void {
    this.getActive(now);
    this.turns.push({
      original,
      translated,
      timestamp: now,
    });
    if (this.turns.length > this.maxTurns) {
      this.turns.shift();
    }
  }

  public clear(): void {
    this.turns = [];
  }
}
