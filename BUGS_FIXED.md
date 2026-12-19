# Upstream Spliit Bugs Fixed in Rattle Port

This document catalogs every genuine, undeniable bug discovered in the upstream
TypeScript spliit-app/spliit financial engine and how the formally verified
Rattle port (with rattle-fin) fixes each one.

---

## Bug 1: Empty `paidFor` Creates Money Out of Thin Air

**Location:** `src/lib/balances.ts`, function `getBalances`, lines 16–46

**Symptom:** When an expense has `paidFor: []` (no participants), the payer is
credited the full amount while nobody is debited. This creates money from
nothing and violates the zero-sum conservation invariant.

```typescript
getBalances([{amount: 10000, paidBy: 'alice', paidFor: []}])
// Result: {alice: {paid: 10000, paidFor: 0, total: 10000}}
// sum(balances) = 10000 ≠ 0
```

**Root Cause:** The balances loop credits `paidBy` unconditionally but calls
`getExpenseShares` only on the (empty) `paidFor` list, so the debit side is
skipped entirely.

**Rattle Fix:** `get_balances` in [src/lib.rt](src/lib.rt) explicitly rejects
expenses with `paid_for.len() == 0` by returning `Err(FinError::InvalidRatios)`
from `get_expense_shares`. The type system ensures no expense can reach
`get_balances` without at least one participant.

---

## Bug 2: Unbalanced Balances Lead to Over-Settlement

**Location:** `src/lib/balances.ts`, function `getSuggestedReimbursements`, lines 95–126

**Symptom:** When `sum(balances) != 0` (unreachable from correct expense
input, but reachable via Bug 1 or Bug 4), the greedy settlement loop emits a
reimbursement for the full creditor amount instead of the actual debt.

**Case 2a: Unbalanced with one creditor, one debtor**

```typescript
// Unbalanced input: alice owes 100, bob is owed 150
getSuggestedReimbursements({
  alice: {paid: 0, paidFor: 100, total: -100},
  bob:   {paid: 0, paidFor: 0,   total: 150}
})
// Result: [{from: 'alice', to: 'bob', amount: 100}]
// Bob receives 100 instead of the 150 he's owed
```

**Case 2b: Both creditors (directly from Bug 1 empty paidFor)**

When expenses have `paidFor: []` (Bug 1), the payer is credited the full amount
and nobody is debited. This creates an unbalanced ledger with two creditors and
zero debtors. The settlement loop then emits a **negative** reimbursement amount!

```typescript
// From Bug 1: two expenses, both with empty paidFor
// alice paid 100 (no split), bob paid 50 (no split)
// Resulting balances: alice +100, bob +50 (both creditors)
getSuggestedReimbursements({
  alice: {paid: 100, paidFor: 0, total: 100},
  bob:   {paid: 50,  paidFor: 0, total: 50}
})
// Result: [{from: 'bob', to: 'alice', amount: -50}]
// NEGATIVE amount! Bob pays Alice -50, which means Alice owes Bob 50!
```

**Root Cause:** The comparator sorts by `total`, then the settlement loop
matches the largest creditor with the largest debtor. When balances are
unbalanced, the creditor's total exceeds the sum of all debts, so the transfer
amount (min of creditor and debtor) underpays. In the all-creditor case, the
algorithm incorrectly treats one creditor as a debtor (negative net), emitting a
negative transfer.

**Rattle Fix:** `get_suggested_reimbursements` in [src/lib.rt](src/lib.rt)
delegates to `fin_settlement::solve_settlement`, which **rejects unbalanced
ledgers explicitly** with `Err(FinError::UnbalancedLedger)` before any matching
occurs. The type system guarantees the input is balanced. Every emitted
`Transfer` has `amount > 0` (ghost invariant!).

---

## Bug 3: `distributeAmount(100, 2.5)` Crashes with TypeError

**Location:** `src/lib/shares.ts`, function `distributeAmount`, line 157

**Symptom:** Passing a fractional `count` (e.g. 2.5) to `distributeAmount`
passes `Array.from({length: 2.5})`, which silently creates an array of length 2.
Then `apportion` uses the array length (2) as `totalShares` but the original
2.5 as `count`, leading to a mismatched loop bound and a TypeError when
accessing out-of-bounds indices.

```typescript
distributeAmount(100, 2.5)
// CRASH: TypeError: Cannot read properties of undefined (reading 'index')
```

**Root Cause:** JavaScript's `Array.from` truncates `{length: 2.5}` to 2
elements, but the `count` parameter is still 2.5. The `apportion` function uses
`count` in the sort comparator and the for-loop, creating out-of-bounds access.

**Rattle Fix:** `distribute_amount` in [src/lib.rt](src/lib.rt) delegates to
`fin_allocate::distribute_even`, which takes a `usize` count (integer-only).
The caller must cast to `usize`, making the fractional case a compile-time
error rather than a runtime crash.

---

## Bug 4: Duplicate `participantId` in `paidFor` Silently Destroys 33% of Expense

**Location:** `src/lib/shares.ts`, function `getExpenseShares`, lines 121–148

**Symptom:** When `paidFor` contains duplicate `participantId` entries, the
apportionment computes shares for all entries, but then the result `Map`
collapses the duplicates (last-write-wins). The collapsed entries lose their
share, leaking money.

```typescript
getExpenseShares({
  amount: 100,
  splitMode: 'EVENLY',
  paidFor: [
    {participantId: 'alice', shares: 1},
    {participantId: 'alice', shares: 1},  // duplicate
    {participantId: 'bob',   shares: 1}
  ]
})
// Result: Map({alice: 33, bob: 34}), sum = 67 ≠ 100
// 33% of the expense vanished
```

**Root Cause:** The function calls `apportion` on all three entries (3 weights),
but then builds the result `Map` using `participantId` as the key. The second
'alice' entry overwrites the first.

**Rattle Fix:** `get_expense_shares` in [src/lib.rt](src/lib.rt) **validates for
duplicates** before calling `fin_allocate::apportion`. Duplicate participant
IDs are rejected with `Err(FinError::DuplicateParticipant)` at validation time,
before any money is allocated.

---

## Bug 5: Negative Shares Break Sign Invariant

**Location:** `src/lib/shares.ts`, function `getExpenseShares`, lines 121–148

**Symptom:** Legacy rows or directly-written data can have negative `shares`
(e.g. refunds stored as -2). The apportionment guard only checks
`totalShares === 0`, not `totalShares < 0`. With negative total shares, the
division and remainder logic flips signs, and shares don't sum correctly.

```typescript
getExpenseShares({
  amount: 100,
  splitMode: 'BY_SHARES',
  paidFor: [
    {participantId: 'a', shares: 1},
    {participantId: 'b', shares: -2}
  ]
})
// totalShares = -1, floor(100/-1) = -100, floor(100*2/(-1)) = -200
// Result: Map({a: -100, b: 200}), sum = 100 (coincidentally correct!)
// But the sign is inverted: participant 'a' gets -100 and 'b' gets 200
```

**Root Cause:** The guard `if (totalShares === 0) return` doesn't catch
`totalShares < 0`. The `Math.floor(exact / totalShares)` with a negative
denominator produces an unexpected sign, and remainder logic breaks.

**Rattle Fix:** `get_expense_shares` in [src/lib.rt](src/lib.rt) **validates
that all shares are positive** (`pf.shares <= 0 → Err(InvalidSplitRatio)`).
Legacy negative shares are rejected at the gate, never reaching apportionment.

---

## Bug 6: Comparator Violates Strict Weak Ordering

**Location:** `src/lib/balances.ts`, function `compareBalancesForReimbursements`, lines 84–93

**Symptom:** The comparator returns `1` when comparing an element with itself
(same participantId, same total), violating the `cmp(x, x) == 0` requirement of
a strict weak ordering. This makes the sort non-deterministic across V8 versions
and engine implementations.

```typescript
// Module-private comparator:
function compareBalancesForReimbursements(b1, b2) {
  if (b1.total > 0 && 0 > b2.total) return -1;
  if (b2.total > 0 && 0 > b1.total) return 1;
  // Fall-through: if signs match or both zero
  return b1.participantId < b2.participantId ? -1 : 1;
}

// Violation:
cmp({participantId: 'x', total: 50}, {participantId: 'x', total: 50})
// Returns 1, not 0. Antisymmetry violated: cmp(a,b)=1 and cmp(b,a)=1
```

**Root Cause:** The fall-through branch returns `1` when `participantId >= participantId`
(even when equal), instead of `0`.

**Rattle Fix:** `fin_settlement::solve_settlement` in
[rattle-fin/settlement/src/lib.rt](../rattle-fin/settlement/src/lib.rt) uses a
**deterministic insertion sort by participant_id** (a strict total order), not a
comparator that depends on balance sign. The sort is proven correct once, and
the settlement algorithm's two-pointer matching is independent of input order.

---

## Bug 7: BY_PERCENTAGE Validation Rounds Tiny Shares to Zero

**Location:** `src/lib/schemas.ts`, lines 182–197

**Symptom:** The validation schema accepts shares like `0.004` and `99.996`
which sum to 100 (passing the `sum !== 10000` check after `* 100` rounding),
but then the transform stores them as integers `[0, 10000]`. Alice's 0.004%
becomes 0 shares, so she's charged nothing while Bob gets everything.

```typescript
expenseFormSchema.safeParse({
  amount: 10000,
  splitMode: 'BY_PERCENTAGE',
  paidFor: [
    {participant: 'alice', shares: '0.004'},  // 0.004% → *100 = 0.4 → rounds to 0
    {participant: 'bob',   shares: '99.996'}  // 99.996% → *100 = 9999.6 → rounds to 10000
  ]
})
// Validation passes, but stored shares = [0, 10000]
// Alice is charged 0% despite passing the noZeroShares check
```

**Root Cause:** The `superRefine` validation checks `sum !== 10000` on the raw
`Number(shares) * 100` values (0.4 + 9999.6 = 10000, passes). But the
`transform` rounds each share independently: `Math.round(0.4) = 0` and
`Math.round(9999.6) = 10000`.

**Rattle Fix:** `get_expense_shares` in [src/lib.rt](src/lib.rt) delegates to
`fin_allocate::apportion`, which uses **Hamilton apportionment** (largest
remainder) on integer weights. The validation ensures weights sum to the
expense amount exactly, and apportionment conserves every penny with
deterministic tie-breaking. No rounding-then-allocation gap exists.

---

## Bug 8: Currency Conversion Uses Binary-Float, 1.005 Rounds Down

**Location:** `src/lib/currency-conversion.ts`, function `convertToGroupCurrency`, lines 26–30

**Symptom:** Converting 1.005 with rate 1 rounds to '1.00' instead of '1.01',
because the IEEE-754 double for 1.005 is actually 1.00499999999999989 (truncated
by binary representation).

```typescript
convertToGroupCurrency(1.005, 1, {decimal_digits: 2})
// Result: '1.00' (should be '1.01')
// IEEE-754: 1.005 ≈ 1.00499999999999989, toFixed(2) truncates
```

**Root Cause:** The function multiplies in binary float (`originalAmount * rate`)
then calls `.toFixed()`, which uses the imprecise double representation instead
of exact decimal arithmetic.

**Rattle Fix:** `convert_to_group_currency` in [src/lib.rt](src/lib.rt) delegates
to `fin_money::Money::convert`, which operates entirely on **exact integer
arithmetic** (`i128` amounts with verified scale factors). The 1.005 case is
represented as `10050 / 10^4` and rounded with the chosen `RoundingMode`,
preserving exact decimal semantics. No binary-float rounding error exists.

---

## Summary Table

| Bug | Function | Symptom | Rattle-Fin Fix |
|-----|----------|---------|----------------|
| 1 | `getBalances` | Empty `paidFor` creates money | Rejects empty participants |
| 2 | `getSuggestedReimbursements` | Unbalanced balances underpay | `UnbalancedLedger` error |
| 3 | `distributeAmount` | Fractional count crashes | `usize` count type |
| 4 | `getExpenseShares` | Duplicate IDs leak 33% | Duplicate validation |
| 5 | `getExpenseShares` | Negative shares break signs | Positive weight check |
| 6 | `compareBalancesForReimbursements` | Non-strict-weak ordering | Deterministic sort by ID |
| 7 | Schema validation | Rounded zero shares | Hamilton apportionment |
| 8 | `convertToGroupCurrency` | Binary-float rounding error | Exact integer decimal |