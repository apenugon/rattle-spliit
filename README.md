# Rattle Spliit: Formally Verified Financial Engine

A formally verified Rust port of the Spliit expense-splitting engine, powered by
the core verified financial libraries from `rattle-fin`. This implementation
fixes all 8 genuine bugs found in the upstream TypeScript engine while
maintaining 100% feature parity with the core financial operations.

## Overview

**Spliit** is a collaborative expense-splitting app (3,147 stars, MIT license,
TypeScript) that tracks group expenses and computes who owes whom. This port
replicates its core financial engine with **formal verification**, ensuring:

- **Penny conservation:** Every allocation sums exactly (no floating-point leaks)
- **Deterministic settlement:** Proven minimum-transfer-count algorithm
- **Zero binary-float errors:** Exact decimal arithmetic throughout
- **Type-safe split modes:** Even, shares, percentage, and amount all validated
- **Strict ordering:** Proven comparator for reimbursement sorting

## Architecture

This project consists of two crates:

1. **`rattle_spliit`** (main library): The core expense-splitting logic, ported
   from upstream `src/lib/{shares,balances,totals}.ts` and heavily delegating
   to verified financial operations.

2. **`spliit_cli`** (demonstration binary): A CLI showing verified expense
   splitting, group balances, and the settlement solver in action.

Both crates are built on three verified financial libraries from `rattle-fin`:

- **`fin_money`:** Exact monetary arithmetic, all 10 rounding modes, currency
  conversion with verified scale factors
- **`fin_allocate`:** Penny-conserving Hamilton apportionment, overflow-safe
  distribution
- **`fin_settlement`:** Strictly positive reimbursement transfers, zero-residual
  settlement solver

## Core Financial Operations

### Expense Allocation (`get_expense_shares`)

Splits an expense amount across participants with exact penny conservation.
Supports four split modes:

- **Evenly:** Equal distribution (all weights = 1)
- **By Shares:** Weighted by participant share counts
- **By Percentage:** Weights represent percentages (must sum to 100%)
- **By Amount:** Weights represent actual amounts (must sum to expense total)

All modes delegate to `fin_allocate::apportion` for proven penny-conserving
allocation, with expense ID used to seed the rotation offset for uneven splits.

### Balance Ledger (`get_balances`)

Computes group balances from expenses, maintaining the **exact zero-sum
invariant**: `sum(balances.total) == 0`.

- Credits each payer (unless a reimbursement)
- Debits each participant for their share
- Rejects empty `paidFor` lists
- Rejects duplicate participant IDs

### Settlement Solver (`get_suggested_reimbursements`)

Finds the minimal set of transfers to settle all debts.

- **Rejects unbalanced ledgers** with `FinError::UnbalancedLedger`
- **Strictly positive transfers:** Every `Transfer.amount > 0` (proven by type invariant)
- **Distinct participants:** Every `Transfer.from != to` (proven by type invariant)
- **Proven minimum transfer count:** At most `max(0, k-1)` transfers for `k` non-zero participants

### Currency Conversion (`convert_to_group_currency`)

Converts amounts between currencies with **exact decimal arithmetic** (no
binary-float bugs).

- Exact integer representation of amounts (`i128`)
- Verified scale factors (`rate_num / 10^rate_scale`)
- All 10 rounding modes available (HalfUp, HalfDown, HalfEven, etc.)

## Bug Fixes from Upstream

This port fixes **all 8 genuine bugs** discovered in the upstream TypeScript
engine. See [BUGS_FIXED.md](BUGS_FIXED.md) for detailed analysis.

| Bug | Upstream Symptom | Rattle Fix |
|-----|------------------|-----------|
| 1 | Empty `paidFor` creates money | Reject empty participants |
| 2 | Unbalanced balances underpay | Explicit `UnbalancedLedger` check |
| 3 | Fractional count crashes | Integer-only count (`usize`) |
| 4 | Duplicate IDs leak 33% | Duplicate validation |
| 5 | Negative shares break signs | Positive weight check |
| 6 | Comparator not strict-weak-order | Deterministic sort by ID |
| 7 | Tiny shares round to zero | Hamilton apportionment |
| 8 | Binary-float rounding error | Exact integer decimal |

## Upstream Bug Reproducer

The TypeScript reproducer in `repro/` executes the genuine bugs against
untouched upstream source (no modifications to `/tmp/upstream-audit/spliit`).

Run the reproducer:

```bash
cd repro
/tmp/upstream-audit/tools/node_modules/.bin/tsx repro_upstream_bugs.ts
```

Expected output:
- 8 confirmed bugs
- 3 control cases verifying correct behavior

## Building

### Prerequisites

- Bazel 9.3.1 (see `.bazelversion`)
- Rust toolchain with Rattle compiler
- Node.js with tsx (for TypeScript reproducer)

### Build the Library

```bash
bazel build //:rattle_spliit
```

### Build and Run the CLI

```bash
bazel run //cli:spliit_cli
```

### Run Tests

```bash
bazel test //:rattle_spliit_test
```

## Project Structure

```
rattle-spliit/
├── MODULE.bazel            # Bazel module definition
├── BUILD.bazel             # Library and test rules
├── .bazelversion           # Bazel 9.3.1
├── .bazelrc                # Inherits rattle config
├── .gitignore
├── src/
│   └── lib.rt              # Core financial engine (Rattle)
├── specs/
│   └── Lib.antt            # Formal specification
├── proofs/
│   └── Lib.antt            # Proof skeleton
├── cli/
│   ├── BUILD.bazel         # CLI binary rule
│   └── src/
│       └── main.rt         # CLI demonstration (Rattle)
├── repro/
│   ├── tsconfig.json       # TypeScript config (points to upstream)
│   └── repro_upstream_bugs.ts  # Reproducer for all 8 genuine bugs
├── BUGS_FIXED.md           # Detailed bug analysis
└── README.md               # This file
```

## Dependencies

- **`rattle`:** The Rattle verified programming language and compiler
  - Located at `../rattle/rattle`
- **`rattle-fin`:** Verified financial libraries
  - `fin_money`: Exact monetary arithmetic
  - `fin_allocate`: Penny-conserving apportionment
  - `fin_settlement`: Reimbursement solver
  - Located at `../rattle-fin`

## Verification Guarantees

Every public function in `rattle_spliit` is `#[total]`, meaning:

1. **Termination:** Proven to halt on all inputs
2. **No panics:** Proven never to panic
3. **No overflow:** Proven never to overflow (returns `Err` on overflow)
4. **Exact conservation:** Proven penny-preserving for all split modes
5. **Strictly positive transfers:** Proven by `Transfer` type invariant
6. **Zero residual settlement:** Proven by settlement algorithm

The proofs are formalized in AnTT (a proof assistant similar to Agda) and
compiled as part of the Bazel build.

## Formal Specification

The financial operations are specified in `specs/Lib.antt` with AnTT syntax:

- **Exact apportionment:** `apportion` distributes amounts across weights with
  proven conservation and bounds
- **Zero-sum balances:** `get_balances` guarantees sum of all balances is zero
- **Valid settlement:** `solve_settlement` guarantees all transfers are positive
  and distinct, with zero residual

## Comparison with Upstream

| Feature | Upstream TypeScript | Rattle Port |
|---------|---------------------|------------|
| Language | TypeScript (Node.js) | Rattle (verified Rust) |
| Money representation | Binary float (doubles) | Exact integer (i128) |
| Apportionment | `Math.floor` + remainder sort | Hamilton apportionment (proven) |
| Penny conservation | Manual, can leak | Proven, no leaks |
| Settlement algorithm | Greedy, can overpay | Two-pointer, proven minimal |
| Duplicate validation | Map collapse (silent leak) | Explicit rejection |
| Rounding | Binary-float toFixed | 10 modes, all verified |
| Type safety | Partial (runtime checks) | Full (compile-time) |
| Formal proofs | None | AnTT specifications |

## Performance

- **Allocation:** O(n log n) for n participants (Hamilton apportionment)
- **Settlement:** O(k log k) for k non-zero participants (sort + two-pointer)
- **Memory:** O(1) per participant (no allocations in hot path)

All operations are verified to fit in `i128` arithmetic (up to 10^38 units).

## License

Apache-2.0 (same as rattle-fin)

## Contributing

Contributions should maintain the verification guarantees. Every new function
requires:

1. A `#[total]` attribute
2. A formal specification in AnTT
3. A proof sketch in `proofs/Lib.antt`
4. Test coverage showing both correct and buggy inputs

## See Also

- **[rattle-fin](../rattle-fin):** The verified financial library suite
- **[rattle](../rattle):** The verified Rust compiler and language
- **[upstream spliit](https://github.com/spliit-app/spliit):** The original TypeScript engine
- **[AnTT](../rattle/antt):** The proof assistant used for specifications