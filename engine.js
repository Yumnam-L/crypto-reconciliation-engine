const csv = require('csv-parser');
const fs = require('fs');
const { UserTx, ExchangeTx } = require('./models');

// Asset alias mapping (case-insensitive handled in comparison)
const ALIASES = {
    'BITCOIN': 'BTC',
    'ETHEREUM': 'ETH',
    'USDT': 'USDT'
};

// Type mapping for opposite perspectives
const TYPE_MAP = {
    'TRANSFER_IN': 'TRANSFER_OUT',
    'TRANSFER_OUT': 'TRANSFER_IN',
    'DEPOSIT': 'WITHDRAWAL',
    'WITHDRAWAL': 'DEPOSIT'
};

function normalizeAsset(asset) {
    const upper = (asset || '').toUpperCase().trim();
    return ALIASES[upper] || upper;
}

function normalizeType(type) {
    return (type || '').toUpperCase().trim();
}

async function ingestCSV(filePath, Model) {
    const results = [];
    return new Promise((resolve, reject) => {
        fs.createReadStream(filePath)
            .pipe(csv())
            .on('data', (row) => {
                const issues = [];
                const doc = { rawRow: row };

                // Parse and validate ID
                doc.txId = row.id || row.txId || row.transaction_id;
                if (!doc.txId) issues.push('Missing Transaction ID');

                // Parse and validate Timestamp
                const ts = new Date(row.timestamp || row.date);
                if (isNaN(ts.getTime())) {
                    issues.push('Invalid Timestamp format');
                    doc.timestamp = null;
                } else {
                    doc.timestamp = ts;
                }

                // Parse and validate Type
                doc.type = normalizeType(row.type || row.action);
                if (!doc.type) issues.push('Missing Type');

                // Parse and validate Asset
                doc.asset = normalizeAsset(row.asset || row.currency || row.coin);
                if (!doc.asset) issues.push('Missing Asset');

                // Parse and Validate Quantity
                const qty = parseFloat(row.quantity || row.amount);
                if (isNaN(qty)) {
                    issues.push('Invalid Quantity (NaN)');
                    doc.quantity = null;
                } else {
                    doc.quantity = Math.abs(qty); // Normalize to absolute quantity
                }

                doc.dataQualityIssues = issues;
                results.push(new Model(doc));
            })
            .on('end', async () => {
                // Clear previous data for the run
                await Model.deleteMany({});
                // Insert all rows, including bad ones
                await Model.insertMany(results, { ordered: false });
                resolve(results.length);
            })
            .on('error', reject);
    });
}

async function runMatching(config) {
    const userTxs = await UserTx.find({});
    const exchangeTxs = await ExchangeTx.find({});
    
    const matched = new Set();
    const exchangeMatched = new Set();
    const results = [];

    const timeTol = config.TIMESTAMP_TOLERANCE_SECONDS * 1000; // ms
    const qtyTol = config.QUANTITY_TOLERANCE_PCT / 100;

    // 1. Try Matching
    for (const uTx of userTxs) {
        if (!uTx.timestamp || !uTx.quantity || !uTx.txId) {
            // Skip matching for fundamentally broken rows, they go straight to unmatched
            continue;
        }

        let bestMatch = null;
        let bestMatchCategory = null;
        let bestReason = '';

        for (const eTx of exchangeTxs) {
            if (exchangeMatched.has(eTx._id.toString()) || !eTx.timestamp || !eTx.quantity) continue;

            // Asset Check
            if (uTx.asset !== eTx.asset) continue;

            // Type Check (Direct or Opposite Perspective)
            const typesMatch = uTx.type === eTx.type || uTx.type === TYPE_MAP[eTx.type];
            if (!typesMatch) continue;

            // Timestamp Check
            const timeDiff = Math.abs(new Date(uTx.timestamp) - new Date(eTx.timestamp));
            if (timeDiff > timeTol) continue;

            // Quantity Check
            const qtyDiff = Math.abs(uTx.quantity - eTx.quantity) / uTx.quantity;
            if (qtyDiff <= qtyTol) {
                // Candidate found
                bestMatch = eTx;
                bestMatchCategory = 'Matched';
                bestReason = `Matched within tolerance (Time diff: ${timeDiff/1000}s, Qty diff: ${(qtyDiff*100).toFixed(4)}%)`;
                break; // Simple first-match logic. For prod, sort by closest timestamp/qty.
            } else {
                // Proximity match but exceeds quantity tolerance -> Conflicting
                bestMatch = eTx;
                bestMatchCategory = 'Conflicting';
                bestReason = `Matched by proximity but quantity differs beyond tolerance (Qty diff: ${(qtyDiff*100).toFixed(4)}%)`;
                break;
            }
        }

        if (bestMatch) {
            results.push({
                category: bestMatchCategory,
                reason: bestReason,
                userTx: uTx.toObject(),
                exchangeTx: bestMatch.toObject()
            });
            matched.add(uTx._id.toString());
            exchangeMatched.add(bestMatch._id.toString());
        }
    }

    // 2. Gather Unmatched User
    for (const uTx of userTxs) {
        if (!matched.has(uTx._id.toString())) {
            let reason = 'No matching exchange transaction found within criteria.';
            if (uTx.dataQualityIssues && uTx.dataQualityIssues.length > 0) {
                reason = `Data quality issues prevented matching: ${uTx.dataQualityIssues.join(', ')}`;
            }
            results.push({
                category: 'Unmatched (User only)',
                reason: reason,
                userTx: uTx.toObject(),
                exchangeTx: null
            });
        }
    }

    // 3. Gather Unmatched Exchange
    for (const eTx of exchangeTxs) {
        if (!exchangeMatched.has(eTx._id.toString())) {
            let reason = 'No matching user transaction found within criteria.';
            if (eTx.dataQualityIssues && eTx.dataQualityIssues.length > 0) {
                reason = `Data quality issues prevented matching: ${eTx.dataQualityIssues.join(', ')}`;
            }
            results.push({
                category: 'Unmatched (Exchange only)',
                reason: reason,
                userTx: null,
                exchangeTx: eTx.toObject()
            });
        }
    }

    return results;
}

module.exports = { ingestCSV, runMatching };
