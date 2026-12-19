const buffer = require("node:buffer");
const SlowBuffer = buffer["SlowBuffer"];
if (!SlowBuffer) {
  buffer["SlowBuffer"] = buffer.Buffer;
}

const express = require("express");
const mongoose = require("mongoose");
const dotenv = require("dotenv");
dotenv.config();
const bodyParser = require("body-parser");
const cors = require("cors");
const cookieParser = require("cookie-parser");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const { seedSuperAdmin } = require("./services/seedSuperAdmin");

// Initialize Express
const app = express();

// 🛡️ Security middleware
app.use(helmet());
app.use(cookieParser());

// 🌐 CORS configuration
const corsOrigin = process.env.CORS_ORIGIN || "*";

app.use(
  cors({
    origin: corsOrigin,
    credentials: corsOrigin !== "*",
    methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization", "x-customer-id"],
  }),
);

// ⏱️ Apply rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5000, // max requests per IP
});
app.use(limiter);

// 🧾 Body parser (keep raw body for Razorpay webhook HMAC)
app.use(
  bodyParser.json({
    verify: (req, res, buf) => {
      req.rawBody = buf.toString("utf8");
    },
  }),
);
app.use(bodyParser.urlencoded({ extended: true }));

// 🗂️ Database connection setup
const isDev =
  process.env.NODE_ENV === "development" ||
  process.env.NODE_ENV === "local" ||
  process.env.NODE_ENV === "dev";

// Only use these env vars:
// - LOCAL_MONGO_URI (dev/local)
// - REMOTE_MONGO_URI (live/prod)
const mongoUri = isDev
  ? process.env.LOCAL_MONGO_URI
  : process.env.REMOTE_MONGO_URI;

// Disable command buffering to catch early DB errors
mongoose.set("bufferCommands", false);

// 🚀 Start the server after DB connection
const startServer = async () => {
  try {
    if (typeof mongoUri !== "string" || mongoUri.trim() === "") {
      throw new Error(
        `MongoDB URI env var is missing. Set ${
          isDev ? "LOCAL_MONGO_URI" : "REMOTE_MONGO_URI"
        }. Current NODE_ENV=${process.env.NODE_ENV || "(not set)"}`,
      );
    }

    await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 5000,
    });

    console.log("✅ Connected to MongoDB");

    // 🌱 Seed initial super admin (first run / empty DB)
    try {
      const result = await seedSuperAdmin();
      if (result?.created) {
        console.log("✅ Seeded super_admin user");
      }
    } catch (e) {
      console.error("⚠️ Super admin seed failed:", e?.message || e);
    }

    // ✅ Import routes *after* DB connection is ready
    const userRoutes = require("./routes/userRoutes");
    const customerRoutes = require("./routes/customerRoutes");
    const productRoutes = require("./routes/productRoutes");
    const syncRoutes = require("./routes/syncRoutes");
    const invoiceRoutes = require("./routes/invoiceRoutes");
    const storeRoutes = require("./routes/storeRouter");
    const reportRoutes = require("./routes/reportRoutes");
    const attendanceRoutes = require("./routes/attendanceRoutes");
    const salaryRoutes = require("./routes/salaryRoutes");
    const ecommerceRoutes = require("./routes/ecommerceRoutes");
    const categoryRoutes = require("./routes/categoryRoutes");
    const aiProxyRoutes = require("./routes/aiProxyRoutes");
    const otpValidationRoutes = require("./routes/otpValidationRoutes");
    const messageReminderRoutes = require("./routes/messageReminderRoutes");
    const productGroupRoutes = require("./routes/productGroupRoutes");

    // 🛒 Register routes
    app.use("/api/users", userRoutes);
    app.use("/api/customers", customerRoutes);
    app.use("/api/products", productRoutes);
    app.use("/api/sync", syncRoutes);
    app.use("/api/invoices", invoiceRoutes);
    app.use("/api/stores", storeRoutes);
    app.use("/api/reports", reportRoutes);
    app.use("/api/attendance", attendanceRoutes);
    app.use("/api/salary", salaryRoutes);
    app.use("/api/ecomm", ecommerceRoutes);
    app.use("/api/categories", categoryRoutes);
    app.use("/api/ai", aiProxyRoutes);
    app.use("/api/otp", otpValidationRoutes);
    app.use("/api/message-reminders", messageReminderRoutes);
    app.use("/api/product-groups", productGroupRoutes);

    // 🖼️ Image upload route (dev/local only)
    const isLocalOrDev = ["development", "local", "dev"].includes(
      process.env.NODE_ENV,
    );
    if (isLocalOrDev) {
      const imageUpload = require("./routes/imageUpload");
      app.use("/api/images", imageUpload);
    }

    // 🖼️ Serve static images in dev
    if (isLocalOrDev) {
      app.use("/images", express.static("images"));
    }

    // ❌ 404 handler
    app.use((req, res) => {
      res.status(404).json({
        error: "Not found",
        code: "NOT_FOUND",
      });
    });

    // ⚠️ Error handling middleware
    app.use((err, req, res, next) => {
      console.error(err.stack);
      res.status(err.status || 500).json({
        error: err.message || "Internal server error",
        code: err.code || "INTERNAL_ERROR",
      });
    });

    // 🧠 Start listening
    const PORT = process.env.PORT || 3000;
    app.listen(PORT, () => {
      console.log(
        `🚀 Server is running on port ${PORT}, env: ${process.env.NODE_ENV}`,
      );
    });
  } catch (err) {
    console.error('❌ Startup error:', err?.stack || err);
    process.exit(1); // Stop app if DB fails
  }
};

// Run startup
startServer();
