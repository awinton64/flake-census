const TEST_INPUT = [11, 12, 13];
const MODES = new Set(['receipt-count', 'restore', 'retry']);

export function isOwnedProbe(mode) {
  return MODES.has(mode);
}

function applyReceipts(messages, applied, receipts) {
  for (const id of messages) {
    if (!applied.has(id)) {
      applied.add(id);
      receipts.push(id);
    }
  }
}

export function runOwnedProbe(mode, injectFault) {
  const receipts = [];
  const applied = new Set();
  applyReceipts(TEST_INPUT.slice(0, 2), applied, receipts);
  // Deliberately seed two regressions in this owned fixture's restore path.
  const restored = mode === 'retry' && injectFault ? new Set() : applied;
  const tail = mode === 'restore' && injectFault ? [] : TEST_INPUT.slice(1);
  applyReceipts(tail, restored, receipts);
  return receipts.length === TEST_INPUT.length && receipts.every((id, index) => id === TEST_INPUT[index]);
}
