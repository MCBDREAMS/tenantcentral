/** Source→target item ID mapping for internal (Graph) mailbox copy. */
export class MailboxIdMap {
  private readonly bySource = new Map<string, string>();

  set(sourceId: string, targetId: string): void {
    this.bySource.set(sourceId, targetId);
  }

  get(sourceId: string): string | undefined {
    return this.bySource.get(sourceId);
  }

  hasSource(sourceId: string): boolean {
    return this.bySource.has(sourceId);
  }

  size(): number {
    return this.bySource.size;
  }

  entries(): Array<{ sourceId: string; targetId: string }> {
    return [...this.bySource.entries()].map(([sourceId, targetId]) => ({ sourceId, targetId }));
  }

  clear(): void {
    this.bySource.clear();
  }
}
