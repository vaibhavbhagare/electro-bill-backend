const Product = require("../models/Product");
const ProductGroup = require("../models/ProductGroup");
const Category = require("../models/Category");
const ProductStats = require("../models/ProductStats");
const mongoose = require("mongoose");
const { parseProductMinStock } = require("../services/minStockHelper");
const { Parser } = require("json2csv");
const {
  permanentDeleteById,
  permanentDeleteMany,
} = require("../services/permanentDeleteService");
const {
  applyPricesForMainProduct,
  detachProductFromGroups,
} = require("../services/productGroupPricing");

const GROUP_PRICE_FIELDS = [
  "mrp",
  "purchasePrice",
  "sellingPrice1",
  "sellingPrice2",
];

async function sendProduct(res, product, req) {
  const priceTouched = GROUP_PRICE_FIELDS.some((field) =>
    Object.prototype.hasOwnProperty.call(req.body || {}, field),
  );
  const body = product.toObject();
  if (!priceTouched) return res.json(body);

  try {
    const groupPriceUpdate = await applyPricesForMainProduct(
      product._id,
      req.user?.userName,
    );
    if (groupPriceUpdate) body.groupPriceUpdate = groupPriceUpdate;
  } catch (err) {
    console.error("product group price apply failed:", err?.message || err);
    body.groupPriceUpdate = { updated: 0, error: err?.message || "Failed" };
  }
  return res.json(body);
}
// Create
exports.createProduct = async (req, res) => {
  try {
    let barcode = req.body.barcode;
    if (!barcode) {
      const timestamp = Date.now().toString().slice(-7);
      const random = Math.floor(100 + Math.random() * 900);
      barcode = timestamp + random;
    }
    // categories can be provided as categories[] or categoryIds[] or legacy category name
    let categories = [];
    if (Array.isArray(req.body.categories) && req.body.categories.length) {
      categories = req.body.categories;
    } else if (Array.isArray(req.body.categoryIds) && req.body.categoryIds.length) {
      categories = req.body.categoryIds;
    }

    const minStock = parseProductMinStock(req.body.minStock);
    const { minStock: _omitMin, ...bodyRest } = req.body;
    const product = new Product({
      ...bodyRest,
      categories,
      barcode,
      ...(minStock !== undefined ? { minStock } : {}),
      createdBy: req.user.userName,
      updatedBy: req.user.userName,
    });
    const saved = await product.save();
    res.status(201).json(saved);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.getProducts = async (req, res) => {
  try {
    // Pagination
    const page = Number(req.query.page) > 0 ? Number(req.query.page) : 1;
    const limit = Number(req.query.limit) > 0 ? Number(req.query.limit) : 10;
    const skip = (page - 1) * limit;

    // Params
    const {
      search = "",
      categoryId,
      hasImage,
      stockStatus,
      purchasePriceMin,
      purchasePriceMax,
      sellingPrice1Min,
      sellingPrice1Max,
      sellingPrice2Min,
      sellingPrice2Max,
      expiryStart,
      expiryEnd,
      updatedBy,
      primaryOnly,
    } = req.query;

    // Build filter as $and of all conditions
    const andConditions = [];

    // Soft delete guard
    andConditions.push({
      $or: [{ deletedAt: { $exists: false } }, { deletedAt: null }],
    });

    // Search block
    if (search && String(search).trim()) {
      // Normalize search: remove spaces and create regex that allows optional spaces between characters
      // This handles cases like "DairyMilk" matching "Dairy Milk" and "dairy milk" matching "Dairy Milk"
      const searchTerm = String(search).trim();
      // Escape special regex characters and allow optional spaces between characters
      const escapedSearch = searchTerm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      // Create pattern that allows optional whitespace between characters
      // "DairyMilk" becomes "D\s*a\s*i\s*r\s*y\s*M\s*i\s*l\s*k" which matches "Dairy Milk"
      const normalizedPattern = escapedSearch.split("").join("\\s*");
      const searchRegex = new RegExp(normalizedPattern, "i");
      
      andConditions.push({
        $or: [
          { name: { $regex: searchRegex } },
          {
            $expr: {
              $regexMatch: {
                input: { $toString: "$secondName" },
                regex: normalizedPattern,
                options: "i",
              },
            },
          },
          {
            $expr: {
              $regexMatch: {
                input: { $toString: "$searchKey" },
                regex: normalizedPattern,
                options: "i",
              },
            },
          },
          {
            $expr: {
              $regexMatch: {
                input: { $toString: "$barcode" },
                regex: String(search),
                options: "i",
              },
            },
          },
        ],
      });
    }

    // categoryId (optional)
    // - categoryId=<ObjectId> => filter by category
    // - categoryId=uncategorized|none => products with no categories
    if (categoryId && String(categoryId).trim()) {
      const raw = String(categoryId).trim();
      const normalized = raw.toLowerCase();

      if (normalized === "uncategorized" || normalized === "none") {
        andConditions.push({
          $or: [
            { categories: { $exists: false } },
            { categories: null },
            { categories: { $size: 0 } },
          ],
        });
      } else if (mongoose.Types.ObjectId.isValid(raw)) {
        andConditions.push({ categories: new mongoose.Types.ObjectId(raw) });
      } else {
        return res.status(400).json({
          error: "Invalid categoryId. Use a valid ObjectId or 'uncategorized'.",
        });
      }
    }

    // hasImage: YES|NO
    if (hasImage === "YES") andConditions.push({ hasImage: true });
    if (hasImage === "NO") andConditions.push({
      $or: [
        { hasImage: false },
        { hasImage: null },
        { hasImage: { $exists: false } }
      ]
    });

    // stockStatus: IN_STOCK|OUT_OF_STOCK
    if (stockStatus === "IN_STOCK") andConditions.push({ stock: { $gt: 0 } });
    if (stockStatus === "OUT_OF_STOCK")
      andConditions.push({ stock: { $lte: 0 } });

    // Helper for numeric range on a field
    const addNumberRange = (field, minVal, maxVal) => {
      const hasMin =
        minVal !== undefined && minVal !== "" && !isNaN(Number(minVal));
      const hasMax =
        maxVal !== undefined && maxVal !== "" && !isNaN(Number(maxVal));
      if (!hasMin && !hasMax) return;

      const cond = {};
      if (hasMin) cond.$gte = Number(minVal);
      if (hasMax) cond.$lte = Number(maxVal);
      andConditions.push({ [field]: cond });
    };

    addNumberRange("purchasePrice", purchasePriceMin, purchasePriceMax);
    addNumberRange("sellingPrice1", sellingPrice1Min, sellingPrice1Max);
    addNumberRange("sellingPrice2", sellingPrice2Min, sellingPrice2Max);

    // Expiry date range (inclusive)
    if (expiryStart || expiryEnd) {
      const cond = {};
      if (expiryStart) cond.$gte = new Date(expiryStart);
      if (expiryEnd) {
        const d = new Date(expiryEnd);
        d.setHours(23, 59, 59, 999);
        cond.$lte = d;
      }
      andConditions.push({ expiryDate: cond });
    }

    // Updated by
    if (updatedBy) andConditions.push({ updatedBy: String(updatedBy) });

    // Main product of a product group (price changes flow to the other packs)
    if (String(primaryOnly || "").toUpperCase() === "YES") {
      const primaryIds = await ProductGroup.distinct("mainProduct");
      andConditions.push({ _id: { $in: primaryIds } });
    }

    const filter = andConditions.length ? { $and: andConditions } : {};
    const sort = { updatedAt: -1 };

    const [products, total] = await Promise.all([
      Product.find(filter).sort(sort).skip(skip).limit(limit).populate('categories', 'name secondaryName slug'),
      Product.countDocuments(filter),
    ]);

    const primaryOnPage = await ProductGroup.find({
      mainProduct: { $in: products.map((p) => p._id) },
    }).distinct("mainProduct");
    const primarySet = new Set(primaryOnPage.map((id) => String(id)));
    const data = products.map((product) => {
      const row = product.toObject();
      row.isGroupPrimary = primarySet.has(String(product._id));
      return row;
    });

    res.status(200).json({
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    });
  } catch (err) {
    console.error("❌ Error in getProducts:", err.message);
    res.status(500).json({ error: "Server error" });
  }
};

// Read one
exports.getProductById = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id).populate('categories', 'name secondaryName slug');
    if (!product) return res.status(404).json({ error: "Product not found" });
    res.json(product);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.getProductByBarcode = async (req, res) => {
  try {
    const product = await Product.findOne({ barcode: req.params.barcode });
    if (!product) return res.status(200).json(null);
    res.json(product);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Update
exports.updateProduct = async (req, res) => {
  try {
    // Handle categories updates: accept categories[] or categoryIds[] or legacy category string
    const updateData = { updatedBy: req.user.userName };
    const fields = { ...req.body };
    delete fields.minStock;

    if (Array.isArray(req.body.categories)) {
      fields.categories = req.body.categories;
    } else if (Array.isArray(req.body.categoryIds)) {
      fields.categories = req.body.categoryIds;
    }

    Object.assign(updateData, fields);

    if ("minStock" in req.body) {
      const parsed = parseProductMinStock(req.body.minStock);
      if (parsed === undefined) {
        await Product.findByIdAndUpdate(req.params.id, {
          $set: updateData,
          $unset: { minStock: "" },
        });
        const cleared = await Product.findById(req.params.id);
        if (!cleared) return res.status(404).json({ error: "Product not found" });
        return sendProduct(res, cleared, req);
      }
      updateData.minStock = parsed;
    }

    delete updateData.groupPriceUpdate;

    const updated = await Product.findByIdAndUpdate(req.params.id, updateData, {
      new: true,
      runValidators: true,
    });

    if (!updated) return res.status(404).json({ error: "Product not found" });
    return sendProduct(res, updated, req);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

// Delete permanently from local + production
exports.deleteProduct = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) return res.status(404).json({ error: "Product not found" });

    const deletedBy = req.user?.userName || "system";
    const productId = String(req.params.id);
    console.log(`Product ${product.name} permanently deleted by ${deletedBy}`);

    const statsIds = await ProductStats.find({ product: productId }).distinct(
      "_id",
    );
    await permanentDeleteMany("productstats", statsIds, deletedBy);
    await permanentDeleteById("products", productId, deletedBy);

    let groupsRemoved = 0;
    try {
      const detached = await detachProductFromGroups(productId);
      groupsRemoved = detached.groupsRemoved || 0;
    } catch (detachErr) {
      console.error("product group detach failed:", detachErr?.message || detachErr);
    }

    res.json({
      message: "Product permanently deleted from local and production",
      deletedBy,
      deletedAt: new Date(),
      cascaded: { productstats: statsIds.length, productGroups: groupsRemoved },
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.exportCsv = async (req, res) => {
  try {
    // Fetch products from DB
    const products = await Product.find().lean();
    const formatDate = (iso) =>
      iso ? new Date(iso).toLocaleDateString("en-GB") : "";
    // Inject running Sr No.
    const productsWithSr = products.map((p, idx) => ({
      srNo: idx + 1,
      expiryDate: formatDate(p.expiryDate), // <-- dd/mm/yyyy
      ...p,
    }));

    // Define CSV columns
    const fields = [
      { label: "Sr No.", value: "srNo" },
      { label: "Barcode", value: "barcode" },
      { label: "Name", value: "name" },
      { label: "Second Name", value: "secondName" },
      { label: "Stock", value: "stock" },
      { label: "Available Stock", value: "" },
      { label: "Purchase Price", value: "purchasePrice" },
      { label: "MRP", value: "mrp" },
      { label: "Selling Price 1", value: "sellingPrice1" },
      { label: "Expiry Date", value: "expiryDate" },
    ];

    const parser = new Parser({ fields, withBOM: true });
    const csv = parser.parse(productsWithSr);

    res
      .status(200)
      .header("Content-Type", "text/csv")
      .attachment("products.csv")
      .send(csv);
  } catch (err) {
    console.error("CSV export failed:", err);
    res.status(400).json({ error: err.message });
  }
};
