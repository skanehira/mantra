import type { Jump, PositionStore } from "./position-store";
export class JumpHistory {
  private store: PositionStore;
  constructor(store: PositionStore) {
    this.store = store;
  }
  push(jump: Jump): void {
    this.store.setJumps([...this.store.jumps(), jump]);
  }
  pop(splitId?: string): Jump | null {
    const jumps = this.store.jumps();
    let index = jumps.length - 1;
    if (splitId !== undefined) {
      index = -1;
      for (let i = jumps.length - 1; i >= 0; i -= 1) {
        const jump = jumps[i];
        if (jump.splitId === undefined || jump.splitId === splitId) {
          index = i;
          break;
        }
      }
    }
    if (index < 0) return null;
    const jump = jumps[index];
    this.store.setJumps([...jumps.slice(0, index), ...jumps.slice(index + 1)]);
    return jump;
  }
  async back(
    url: string,
    port: { open(url: string, jump: Jump): void | Promise<void>; place(jump: Jump): void },
    entry?: string,
    splitId?: string,
  ): Promise<void> {
    const jump = this.pop(splitId);
    if (jump === null) return;
    if (jump.url !== url || jump.entry !== entry) await port.open(jump.url, jump);
    port.place(jump);
  }
}
