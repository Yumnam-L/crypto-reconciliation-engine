require('dotenv').config();
const express = require('express');
const mongoose = require('mongoose');
const multer = require('multer');
const { Parser } = require('json2csv'); // Used for CSV report generation
const { UserTx, ExchangeTx, Report } = require('./models');
const { ingestCSV, runMatching } = require('./engine');

const app = express();
app.use(express.json());

// Setup multer for CSV file uploads
const upload = multer({ dest: 'uploads/' });

// Connect to MongoDB
mongoose.connect(process.env.MONGODB_URI)
    .then(() => console.log('Connected to MongoDB'))
    .catch(err => console.error('MongoDB connection error:', err));

// Helper to generate CSV from report items
function generateCSV(items) {
    const flattened = items.map(item => ({
        category: item.category,
        reason: item.reason,
        user_txId: item.userTx?.txId || '',
        user_timestamp: item.userTx?.timestamp || '',
        user_type: item.userTx?.type || '',
        user_asset: item.userTx?.asset || '',
        user_quantity: item.userTx?.quantity || '',
        exchange_txId: item.exchangeTx?.txId || '',
        exchange_timestamp: item.exchangeTx?.timestamp || '',
        exchange_type: item.exchangeTx?.type || '',
        exchange_asset: item.exchangeTx?.asset || '',
        exchange_quantity: item.exchangeTx?.quantity || ''
    }));

    const parser = new Parser({});
    return parser.parse(flattened);
}

/**
 * POST /reconcile
 * Trigger reconciliation run. Accepts optional config overrides in body.
 * Expects form-data with files 'user' and 'exchange'
 */
app.post('/reconcile', upload.fields([
    { name: 'user', maxCount: 1 },
    { name: 'exchange', maxCount: 1 }
]), async (req, res) => {
    try {
        if (!req.files || !req.files.user || !req.files.exchange) {
            return res.status(400).json({ error: 'Both user and exchange CSV files are required.' });
        }

        // Merge default config with request body overrides
        const config = {
            TIMESTAMP_TOLERANCE_SECONDS: parseInt(req.body.TIMESTAMP_TOLERANCE_SECONDS || process.env.TIMESTAMP_TOLERANCE_SECONDS || 300),
            QUANTITY_TOLERANCE_PCT: parseFloat(req.body.QUANTITY_TOLERANCE_PCT || process.env.QUANTITY_TOLERANCE_PCT || 0.01)
        };

        // 1. Ingest Data
        await ingestCSV(req.files.user[0].path, UserTx);
        await ingestCSV(req.files.exchange[0].path, ExchangeTx);

        // 2. Run Matching
        const items = await runMatching(config);

        // 3. Generate Report & Save
        const runId = `run_${Date.now()}`;
        const summary = {
            matched: items.filter(i => i.category === 'Matched').length,
            conflicting: items.filter(i => i.category === 'Conflicting').length,
            unmatchedUser: items.filter(i => i.category === 'Unmatched (User only)').length,
            unmatchedExchange: items.filter(i => i.category === 'Unmatched (Exchange only)').length
        };

        const report = new Report({ runId, config, summary, items });
        await report.save();

        res.json({ runId, summary, message: 'Reconciliation completed successfully.' });

    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Reconciliation failed', details: error.message });
    }
});

/**
 * GET /report/:runId
 * Fetch the full reconciliation report for a run (CSV format)
 */
app.get('/report/:runId', async (req, res) => {
    const report = await Report.findOne({ runId: req.params.runId });
    if (!report) return res.status(404).json({ error: 'Report not found' });

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="report_${req.params.runId}.csv"`);
    res.send(generateCSV(report.items));
});

/**
 * GET /report/:runId/summary
 * Fetch just the counts
 */
app.get('/report/:runId/summary', async (req, res) => {
    const report = await Report.findOne({ runId: req.params.runId }).select('summary');
    if (!report) return res.status(404).json({ error: 'Report not found' });
    res.json(report.summary);
});

/**
 * GET /report/:runId/unmatched
 * Fetch only unmatched rows with reasons
 */
app.get('/report/:runId/unmatched', async (req, res) => {
    const report = await Report.findOne({ runId: req.params.runId });
    if (!report) return res.status(404).json({ error: 'Report not found' });

    const unmatched = report.items.filter(
        i => i.category === 'Unmatched (User only)' || i.category === 'Unmatched (Exchange only)'
    );
    
    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename="unmatched_${req.params.runId}.csv"`);
    res.send(generateCSV(unmatched));
});

// Start Server
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Reconciliation Engine running on port ${PORT}`);
});
