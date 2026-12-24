import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const dataScript = readFileSync(new URL('../app/js/data.js', import.meta.url), 'utf8');
const storeScript = readFileSync(new URL('../app/js/store.js', import.meta.url), 'utf8');
const storageKey = 'kakeibo-v1';

function loadApp(saved = null) {
  const storage = new Map([[storageKey, saved]]);
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  };

  // Classic scripts share a global scope in the page. Give each test its own.
  const context = createContext({ localStorage });
  runInContext(dataScript, context, { filename: 'data.js' });
  runInContext(storeScript, context, { filename: 'store.js' });
  return runInContext('({ KData, KStore, localStorage })', context);
}

test('monthStart and monthKey round-trip padded years and months through shiftMonth', () => {
  const { KStore } = loadApp();
  assert.equal(KStore.shiftMonth('0042-02', 0), '0042-02');
  assert.equal(KStore.shiftMonth('2024-09', 1), '2024-10');
  assert.equal(KStore.monthName('2024-02'), 'February 2024');
});

test('monthStart rejects malformed and out-of-range months', () => {
  const { KStore } = loadApp();
  for (const month of ['24-01', '2024-1', '2024/01', '2024-00', '2024-13', '2024-01-01', '']) {
    assert.throws(() => KStore.shiftMonth(month, 0), /Choose a valid month/, month);
  }
});

test('shiftMonth crosses year boundaries in both directions', () => {
  const { KStore } = loadApp();
  assert.equal(KStore.shiftMonth('2024-12', 1), '2025-01');
  assert.equal(KStore.shiftMonth('2025-01', -1), '2024-12');
  assert.equal(KStore.shiftMonth('2024-11', 15), '2026-02');
});

test('shiftMonth clamps shifts at the first and last supported months', () => {
  const { KStore } = loadApp();
  assert.equal(KStore.shiftMonth('0001-01', -1), '0001-01');
  assert.equal(KStore.shiftMonth('9999-12', 1), '9999-12');
});

test('seed creates six months of income and expenses ending in the supplied month', () => {
  const { KData } = loadApp();
  const entries = KData.seed(new Date(2025, 0, 31));
  const months = [...new Set(entries.map(entry => entry.date.slice(0, 7)))];
  assert.deepEqual(months, ['2024-08', '2024-09', '2024-10', '2024-11', '2024-12', '2025-01']);
  for (const month of months) {
    const monthly = entries.filter(entry => entry.date.startsWith(month));
    assert.ok(monthly.some(entry => entry.type === 'income' && entry.category === 'Salary'));
    assert.ok(monthly.some(entry => entry.type === 'expense' && entry.category === 'Rent'));
  }
});

for (const [problem, saved] of [
  ['non-array transactions', '{"transactions":{},"budgets":{}}'],
  ['missing budgets', '{"transactions":[]}'],
  ['null budgets', '{"transactions":[],"budgets":null}'],
  ['non-object budgets', '{"transactions":[],"budgets":"invalid"}'],
  ['invalid JSON', '{"transactions":']
]) {
  test(`readSaved rejects ${problem} and the store replaces the invalid data with seed entries`, () => {
    const { KStore, localStorage } = loadApp(saved);
    const replacement = JSON.parse(localStorage.getItem(storageKey));
    assert.deepEqual(replacement.budgets, {});
    assert.ok(replacement.transactions.length > 0);
    const first = replacement.transactions[0];
    const monthly = KStore.transactions(first.date.slice(0, 7));
    assert.ok(monthly.some(entry => entry.id === first.id));
  });
}

test('readSaved restores transactions and applies budget overrides only to their month', () => {
  const saved = JSON.stringify({
    transactions: [
      { date: '2025-01-02', type: 'income', category: 'Salary', amount: 10000 },
      { date: '2025-01-03', type: 'expense', category: 'Groceries', amount: 2500 },
      { date: '2024-12-31', type: 'expense', category: 'Groceries', amount: 900 }
    ],
    budgets: { '2025-01': { Groceries: 5000 } }
  });
  const { KData, KStore, localStorage } = loadApp(saved);
  assert.equal(localStorage.getItem(storageKey), saved);
  assert.deepEqual({ ...KStore.totals('2025-01') }, {
    income: 10000, expenses: 2500, balance: 7500, savingsRate: 75
  });
  const groceries = month => KStore.categories(month).find(item => item.name === 'Groceries');
  assert.deepEqual({ ...groceries('2025-01') }, {
    name: 'Groceries', spent: 2500, budget: 5000, remaining: 2500, percent: 50
  });
  assert.equal(groceries('2024-12').budget, KData.defaults.Groceries);
});
