const express = require('express');
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');

// --- Configuration ---
const app = express();
const PORT = process.env.PORT || 3000;
const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/fire_insurance_quotes';

// --- Emulated Data from CSV files ---
// In a production app, this data would be moved to separate JSON files or a database.

// Data derived from "COMPLETE FOR BSUS.csv"
const bsusRates = {
    "Elementary and secondary schools": { "flexaRate": 0.20, "stfiRate": 0.22, "hazardCategory": "Light" },
    "Office premises": { "flexaRate": 0.20, "stfiRate": 0.22, "hazardCategory": "Light" },
    "Non Individual Dwelling": { "flexaRate": 0.24, "stfiRate": 0.22, "hazardCategory": "Light" },
    "Restaurant": { "flexaRate": 1.50, "stfiRate": 0.30, "hazardCategory": "Ordinary" },
    "Shops for storage and sale of non-hazardous goods": { "flexaRate": 0.46, "stfiRate": 0.52, "hazardCategory": "Light" },
    "Water Treatment Plant/Water Tanks": { "flexaRate": 0.14, "stfiRate": 0.37, "hazardCategory": "Light" },
    "Sugar factories": { "flexaRate": 0.55, "stfiRate": 0.37, "hazardCategory": "Light" }
    // ... This should be populated with all ~400 occupancies from the BSUS sheet
};

// Data derived from "COMPLETE FOR BLUS.csv"
const blusRates = {
    "Elementary and secondary schools": { "flexaRate": 0.20, "stfiRate": 0.22, "hazardCategory": "Light" },
    "Office premises": { "flexaRate": 0.20, "stfiRate": 0.22, "hazardCategory": "Light" },
    "Storage in Open of Category I hazaardous Goods": { "flexaRate": 6.13, "stfiRate": 0.52, "hazardCategory": "Extra High" },
    "Cold Storage premises": { "flexaRate": 1.07, "stfiRate": 0.52, "hazardCategory": "Ordinary" },
    "Sugar factories": { "flexaRate": 0.55, "stfiRate": 0.37, "hazardCategory": "Light" }
    // ... This should be populated with all ~400 occupancies from the BLUS sheet
};

// Data from various sheets for EQ rates
const earthquakeRates = {
    "Manufacturing": { "Zone I": 0.50, "Zone II": 0.25, "Zone III": 0.10, "Zone IV": 0.05 },
    "Non-Manufacturing": { "Zone I": 0.25, "Zone II": 0.15, "Zone III": 0.10, "Zone IV": 0.05 },
    "Residential": { "Zone I": 0.15, "Zone II": 0.10, "Zone III": 0.10, "Zone IV": 0.05 }
};

// Data from "Terrorism.csv"
const terrorismRates = {
    "Residential": 0.07, "Non-Manufacturing": 0.13, "Manufacturing": 0.21
};


// --- Middleware ---
app.use(express.json());

// --- Database Connection ---
mongoose.connect(MONGO_URI)
    .then(() => console.log('Successfully connected to MongoDB.'))
    .catch(err => {
        console.error('Database connection error:', err);
        process.exit(1);
    });

// --- Database Schema ---
const quoteSchema = new mongoose.Schema({
    quoteId: { type: String, required: true, unique: true },
    productName: String,
    calculationDetails: {
        totalInsuredValue: Number,
        rates: { flexaRate: Number, stfiRate: Number, eqRate: Number, terrorismRate: Number },
        premiums: { flexaPremium: Number, stfiPremium: Number, eqPremium: Number, terrorismPremium: Number, totalPremium: Number }
    },
    finalPremium: { type: Number, required: true },
    gstAmount: Number,
    grossPremium: Number,
    inputData: mongoose.Schema.Types.Mixed,
    createdAt: { type: Date, default: Date.now }
});

const Quote = mongoose.model('Quote', quoteSchema);

const pincodeToZoneSchema = new mongoose.Schema({
    Pincode: { type: Number, required: true, unique: true },
    'Tariff Description': { type: String, required: true }
}, { collection: 'pincodeToZones', strict: false });

const PincodeToZone = mongoose.model('PincodeToZone', pincodeToZoneSchema);

// --- Core Calculation Logic ---
async function calculatePremiumLogic(data) {
    const {
        buildingValue = 0, plantAndMachineryValue = 0, stockValue = 0, otherContentsValue = 0,
        pincode, occupancy, occupancyType, needTerrorism = false,
        // Additional fields for storage, not yet used in rating but important
        buildingAge, claimsInLast3Years, hasBasement
    } = data;

    // 1. Determine Product Type and Validate Sum Insured
    const totalInsuredValue = buildingValue + plantAndMachineryValue + stockValue + otherContentsValue;
    let productName;
    let applicableRateTable;

    if (totalInsuredValue <= 0) {
        throw new Error('Total insured value must be positive.');
    } else if (totalInsuredValue <= 50000000) { // 5 Crore
        productName = 'BHARAT SOOKSHMA UDYAM SURAKSHA (BSUS)';
        applicableRateTable = bsusRates;
    } else if (totalInsuredValue <= 500000000) { // 50 Crore
        productName = 'BHARAT LAGHU UDYAM SURAKSHA (BLUS)';
        applicableRateTable = blusRates;
    } else {
        throw new Error('Total Sum Insured exceeds the maximum limit of 50 Crore.');
    }

    // 2. Lookups
    console.log(`Searching for pincode: ${pincode} (type: ${typeof pincode})`);
    const pincodeData = await PincodeToZone.findOne({ Pincode: Number(pincode) });
    console.log(`pincodeData from DB:`, pincodeData);
    if (!pincodeData) throw new Error(`Pincode ${pincode} not found in EQ Zone database.`);
    const eqZone = pincodeData['Tariff Description'];

    const ratesForOccupancy = applicableRateTable[occupancy];
    if (!ratesForOccupancy) throw new Error(`Rates for occupancy "${occupancy}" not found in the ${productName} rate table.`);

    // 3. Get Base Rates (per mille - i.e., per 1000)
    const flexaRate = ratesForOccupancy.flexaRate || 0;
    const stfiRate = ratesForOccupancy.stfiRate || 0;

    const eqRatesForType = earthquakeRates[occupancyType] || earthquakeRates["Non-Manufacturing"];
    const eqRate = eqRatesForType[eqZone] || 0;

    const terrorismRate = needTerrorism ? (terrorismRates[occupancyType] || 0) : 0;

    // 4. Calculate Premiums
    const calculate = (rate) => (totalInsuredValue / 1000) * rate;

    const flexaPremium = calculate(flexaRate);
    const stfiPremium = calculate(stfiRate);
    const eqPremium = calculate(eqRate);
    const terrorismPremium = calculate(terrorismRate);

    const totalPremium = flexaPremium + stfiPremium + eqPremium + terrorismPremium;
    const gstAmount = totalPremium * 0.18; // Assuming 18% GST
    const grossPremium = totalPremium + gstAmount;

    return {
        productName,
        calculationDetails: {
            totalInsuredValue,
            rates: { flexaRate, stfiRate, eqRate, terrorismRate: terrorismRate || null },
            premiums: {
                flexaPremium: parseFloat(flexaPremium.toFixed(2)),
                stfiPremium: parseFloat(stfiPremium.toFixed(2)),
                eqPremium: parseFloat(eqPremium.toFixed(2)),
                terrorismPremium: parseFloat(terrorismPremium.toFixed(2)),
                totalPremium: parseFloat(totalPremium.toFixed(2)),
            }
        },
        finalPremium: parseFloat(totalPremium.toFixed(2)),
        gstAmount: parseFloat(gstAmount.toFixed(2)),
        grossPremium: parseFloat(grossPremium.toFixed(2))
    };
}

// --- API Routes ---
app.post('/api/calculate-premium', async (req, res) => {
    try {
        const calculationResult = await calculatePremiumLogic(req.body);

        const newQuote = new Quote({
            quoteId: `QU-${uuidv4()}`,
            ...calculationResult,
            inputData: req.body
        });

        const savedQuote = await newQuote.save();
        res.status(201).json(savedQuote);

    } catch (error) {
        console.error('Error during premium calculation:', error.message);
        return res.status(400).json({ error: error.message });
    }
});

// --- Server Start ---
app.listen(PORT, () => {
    console.log(`Server is running on http://localhost:${PORT}`);
});

