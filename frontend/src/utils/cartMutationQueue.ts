// JAVITH 19-12-2026,SuMu: Keep till writes in order. Only combine adjacent, identical taps before their request starts.
export function createCartMutationQueue() {
  let tail = Promise.resolve();
  let waiting: { key: string; count: number } | null = null;
  let pending = 0;

  function enqueue(key: string | null, send: (count: number) => Promise<void>) {
    pending++;
    if (key && waiting?.key === key) {
      waiting.count++;
      return tail;
    }
    const batch = { key: key ?? "", count: 1 };
    waiting = batch;
    const run = async () => {
      if (waiting === batch) waiting = null;
      try {
        await send(batch.count);
      } finally {
        pending -= batch.count;
      }
    };
    tail = tail.then(run, run);
    return tail;
  }

  return {
    enqueue,
    pending: () => pending,
  };
}

export interface PendingTap {
  code: string;
  description: string;
  price: number;
  uom: string;
  targetId?: string;
}

interface GridLine extends PendingTap {
  id: string;
  itemType?: string;
  qty: number;
  disc: number;
  amount: number;
  pending?: boolean;
}

// JAVITH 19-12-2026,SuMu: Restore immediate grid feedback without passing provisional quantities to checkout or promotions.
export function previewTouchRows(cart: GridLine[], taps: PendingTap[]): GridLine[] {
  if (!taps.length) return cart;
  const rows = cart.slice();
  for (const tap of taps) {
    let index = rows.length - 1;
    for (; index >= 0; index--) {
      const row = rows[index];
      if (tap.targetId ? row.id === tap.targetId :
        row.code === tap.code && row.qty > 0 && row.itemType === "NORMAL" &&
        row.description.toUpperCase() === tap.description.toUpperCase() && Math.abs(row.price - tap.price) < 0.01) break;
    }
    if (index < 0) {
      if (!tap.targetId) {
        rows.push({ ...tap, id: `pending-${rows.length}`, itemType: "NORMAL", qty: 1, disc: 0, amount: tap.price, pending: true });
      }
      continue;
    }
    const row = rows[index];
    rows[index] = { ...row, qty: row.qty + 1, amount: Number((row.amount + tap.price).toFixed(2)), pending: true };
  }
  return rows;
}
