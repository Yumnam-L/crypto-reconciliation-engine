const mongoose = require('mongoose');

const transactionSchemaDef = {
    txId: { type: String, required: true },
    timestamp: { type: Date, required: true },
    type: { type: String, required: true },
    asset: { type: String, required: true },
    quantity: { type: Number, required: true },
    rawRow: { type: mongoose.Schema.Types.Mixed },
    dataQualityIssues: [{ type: String }]
};

const userTxSchema = new mongoose.Schema(transactionSchemaDef);
const exchangeTxSchema = new mongoose.Schema(transactionSchemaDef);

const reportItemSchema = new mongoose.Schema({
    category: { type: String, enum: ['Matched', 'Conflicting', 'Unmatched (User only)', 'Unmatched (Exchange only)'], required: true },
    reason: { type: String },
    userTx: { type: mongoose.Schema.Types.Mixed },
    exchangeTx: { type: mongoose.Schema.Types.Mixed }
});

const reportSchema = new mongoose.Schema({
    runId: { type: String, required: true, unique: true },
    timestamp: { type: Date, default: Date.now },
    config: { type: mongoose.Schema.Types.Mixed },
    summary: {
        matched: { type: Number, default: 0 },
        conflicting: { type: Number, default: 0 },
        unmatchedUser: { type: Number, default: 0 },
        unmatchedExchange: { type: Number, default: 0 }
    },
    items: [reportItemSchema]
});

module.exports = {
    UserTx: mongoose.model('UserTx', userTxSchema),
    ExchangeTx: mongoose.model('ExchangeTx', exchangeTxSchema),
    Report: mongoose.model('Report', reportSchema)
};
