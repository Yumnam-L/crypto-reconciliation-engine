# Crypto Transaction Reconciliation Engine

A Node.js-based reconciliation engine that ingests messy transaction data from both a user and an exchange, matches corresponding transactions across the two sources despite discrepancies, and produces a structured reconciliation report via REST API.

## Prerequisites

- [Node.js](https://nodejs.org/) (v16.x or higher)
- [MongoDB](https://www.mongodb.com/) (Running locally or a connection string to a remote instance)

## Setup Instructions

1. **Clone/Navigate to the project directory:**
   ```bash
   cd crypto-reconciliation
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```
   *(Note: If you use the CSV report generation, ensure `json2csv` is installed: `npm install json2csv`)*

3. **Configure Environment Variables:**
   Create a `.env` file in the root directory by copying the example below. Modify as needed.
   ```env
   PORT=3000
   MONGODB_URI=mongodb://localhost:27017/crypto_recon
   TIMESTAMP_TOLERANCE_SECONDS=300
   QUANTITY_TOLERANCE_PCT=0.01
   ```

4. **Start the Server:**
   ```bash
   node server.js
   ```
   The API will be available at `http://localhost:3000`.

## API Endpoints

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/reconcile` | Triggers a reconciliation run. Accepts `multipart/form-data` with files `user` and `exchange`. Also accepts optional config overrides in the form body: `TIMESTAMP_TOLERANCE_SECONDS` and `QUANTITY_TOLERANCE_PCT`. |
| `GET` | `/report/:runId` | Downloads the full reconciliation report for a specific run in CSV format. |
| `GET` | `/report/:runId/summary` | Returns a JSON object with the counts of matched, conflicting, and unmatched transactions. |
| `GET` | `/report/:runId/unmatched` | Downloads only the unmatched rows with reasons in CSV format. |

### Example Usage

**Trigger Reconciliation:**
```bash
curl -X POST http://localhost:3000/reconcile \
  -F "user=@./user_transactions.csv" \
  -F "exchange=@./exchange_transactions.csv" \
  -F "TIMESTAMP_TOLERANCE_SECONDS=600"
```

**Get Summary:**
```bash
curl http://localhost:3000/report/run_1690000000000/summary
```

---

## Key Decisions & Assumptions on Unclear Requirements

During the development of this engine, several ambiguities in the assignment were resolved using the following logic:

### 1. Opposite Perspective Handling (Negative Quantities)
**Requirement:** *`TRANSFER_IN` on the exchange may appear as `TRANSFER_OUT` on the user side.*
**Decision:** While the type mapping is straightforward, the treatment of the `quantity` field in opposite perspectives is ambiguous. Often, exchanges represent outflows as negative numbers (e.g., `-1.5 BTC`), while users record the absolute value (`1.5 BTC`). The engine normalizes all quantities to absolute values (`Math.abs(qty)`) before comparing. This ensures a match is found regardless of the sign convention used by either source.

### 2. Matching Strategy: "First-Best" vs. "Global-Optimal"
**Requirement:** *Write a matching algorithm that pairs transactions.*
**Decision:** The assignment does not specify what to do if multiple exchange transactions match a single user transaction within the tolerance windows. The current implementation uses a **"First-Best"** approach: it iterates through user transactions and matches with the first valid exchange transaction it finds. 
*Trade-off:* This is fast and works well for clean data, but in highly congested timeframes (e.g., high-frequency trading), it can lead to sub-optimal pairings. A global-optimal approach (e.g., using the Hungarian algorithm or sorting by closest timestamp proximity first) would be more robust but significantly more complex and slower.

### 3. Defining "Conflicting" vs. "Unmatched"
**Requirement:** *Conflicting: matched by ID or proximity, but key fields differ beyond tolerance. Unmatched: not found.*
**Decision:** If two transactions match on Asset and Type (or mapped Type) and fall within the Timestamp tolerance window, but the Quantity difference exceeds the `QUANTITY_TOLERANCE_PCT`, they are categorized as **Conflicting**. If they fail the timestamp window or the asset/type checks entirely, they are categorized as **Unmatched**. This prevents transactions that are clearly the same event (but have a data-entry error in quantity) from being lost in the "Unmatched" bucket.

### 4. Handling Bad Data
**Requirement:** *Do not silently drop bad rows, flag them with a reason.*
**Decision:** Rows with missing IDs, unparseable dates, or non-numeric quantities are still ingested into the database. They are flagged with an array of `dataQualityIssues`. During the matching phase, transactions missing critical matching fields (Timestamp, Quantity, ID) are automatically skipped from the matching loop and placed directly into the **Unmatched** category with a reason explicitly stating that data quality issues prevented matching.

### 5. CSV Column Name Variations
**Requirement:** *The data has been intentionally made messy.*
**Decision:** The ingestion engine does not assume standard column names. It checks for common aliases during parsing (e.g., `id` / `txId` / `transaction_id`, `asset` / `currency` / `coin`, `timestamp` / `date`). This makes the engine resilient to slight formatting changes between different exchange export formats.

### 6. Asset Alias Mapping
**Requirement:** *Handle common aliases like BTC = Bitcoin.*
**Decision:** A hardcoded `ALIASES` dictionary is used to normalize assets to their tickers (e.g., `Bitcoin` -> `BTC`, `Ethereum` -> `ETH`). All comparisons are done case-insensitively. While a hardcoded dictionary works for a test, a production system would ideally query an external asset registry or maintain a database collection of aliases.