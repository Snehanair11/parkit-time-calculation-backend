// ------------------- IMPORTS -------------------
const express = require("express");
const { SerialPort } = require("serialport");
const { ReadlineParser } = require("@serialport/parser-readline");
const { MongoClient } = require("mongodb");
const path = require("path");

// ------------------- CONFIG -------------------
const app = express();
const PORT = 3000;
const MONGO_URI = "mongodb+srv://snehasnair1149:EbHrylGWLOYaNfyL@cluster0.xysjr.mongodb.net/?retryWrites=true&w=majority";
const DB_NAME = "parkitt";
const COLLECTION_NAME = "parking_logs";

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, "../frontend")));

// ------------------- DATABASE -------------------
let db, collection;
MongoClient.connect(MONGO_URI)
  .then((client) => {
    db = client.db(DB_NAME);
    collection = db.collection(COLLECTION_NAME);
    console.log("✅ MongoDB connected");
  })
  .catch((err) => console.error("❌ MongoDB error:", err));

// ------------------- SERIAL PORT -------------------
const port = new SerialPort({ path: "COM3", baudRate: 9600 });
const parser = port.pipe(new ReadlineParser({ delimiter: "\n" }));

let latestSlotData = {}; // store latest entry/exit for frontend

port.on("open", () => {
  console.log("🔌 Serial COM3 opened @ 9600");
});

parser.on("data", async (line) => {
  const str = line.toString().trim();
  if (str.includes("Arduino ready")) return; // ignore text
  try {
    const data = JSON.parse(str); // { slot_id, status, entry_time }
    const { slot_id, status, entry_time } = data;

    // Store in memory
    latestSlotData[slot_id] = { ...data, paid: false, exit_time: null };

    if (status === "occupied") {
      await collection.insertOne({
        slot_id,
        status,
        entry_time,
        exit_time: null,
        minutes: null,
        fee: null,
        paid: false,
      });
      console.log(`🚗 Vehicle entered slot ${slot_id}, entry_time: ${entry_time}`);
    }
  } catch (err) {
    console.error("⚠️ Serial parse error:", err);
  }
});

// ------------------- API ROUTES -------------------

// Fetch latest slot info
app.get("/api/slot/:id", async (req, res) => {
  const slot_id = req.params.id;
  if (latestSlotData[slot_id]) return res.json({ success: true, ...latestSlotData[slot_id] });

  const slot = await collection.findOne({ slot_id }, { sort: { _id: -1 } });
  if (!slot) return res.json({ success: false, message: "Slot not found" });

  res.json({ success: true, ...slot });
});

// STOP PARKING
app.post("/api/stop-parking", async (req, res) => {
  try {
    const { slot_id } = req.body;
    const slot = latestSlotData[slot_id];

    if (!slot || slot.status !== "occupied")
      return res.json({ success: false, error: "Slot not occupied" });

    // UTC exit time
    const exit_time = new Date().toISOString();

    const minutes = Math.ceil((new Date(exit_time) - new Date(slot.entry_time)) / 60000);
    const fee = minutes * 10; // ₹10 per minute

    // Update the latest occupied document in MongoDB
    await collection.findOneAndUpdate(
      { slot_id, status: "occupied" },
      { $set: { exit_time, minutes, fee, status: "payment_pending", paid: false } },
      { sort: { _id: -1 }, returnDocument: "after" }
    );

    latestSlotData[slot_id] = { ...slot, exit_time, minutes, fee, status: "payment_pending", paid: false };

    res.json({ success: true, slot_id, exit_time, minutes, fee });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});
// PAY NOW
app.post("/api/pay", async (req, res) => {
  try {
    const { slot_id } = req.body;
    const slot = latestSlotData[slot_id];

    if (!slot || slot.status !== "payment_pending")
      return res.json({ success: false, error: "Payment not pending" });

    // Update the same document in MongoDB
    await collection.findOneAndUpdate(
      { slot_id, status: "payment_pending" },
      { $set: { paid: true, status: "empty" } },
      { sort: { _id: -1 }, returnDocument: "after" }
    );

    latestSlotData[slot_id] = { ...slot, paid: true, status: "empty" };

    res.json({ success: true, message: "Payment successful" });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// ------------------- START SERVER -------------------
app.listen(PORT, () => console.log(`🚀 Server running at http://localhost:${PORT}`));