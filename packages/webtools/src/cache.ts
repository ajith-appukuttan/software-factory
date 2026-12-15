/** A small in-memory cache with a time limit and a size limit (oldest out first). Redis in production (Stage 16). */
export class TtlCache<V> {
  private items = new Map<string, { value: V; at: number }>();
  constructor(private readonly ttlMs: number, private readonly max = 100, private readonly now = () => Date.now()) {}

  get(key: string): V | undefined {
    const hit = this.items.get(key);
    if (!hit) return undefined;
    if (this.now() - hit.at > this.ttlMs) {
      this.items.delete(key);
      return undefined;
    }
    this.items.delete(key); // most recently used goes to the end
    this.items.set(key, hit);
    return hit.value;
  }

  set(key: string, value: V) {
    this.items.delete(key);
    this.items.set(key, { value, at: this.now() });
    while (this.items.size > this.max) this.items.delete(this.items.keys().next().value!);
  }
}
