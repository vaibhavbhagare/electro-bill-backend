const mongoose = require("mongoose");
const Product = require("../models/Product");
const ProductGroup = require("../models/ProductGroup");
const {
  applyGroupPrices,
} = require("../services/productGroupPricing");

const PRODUCT_FIELDS =
  "name secondName barcode unit mrp purchasePrice sellingPrice1 sellingPrice2";

const activeProductFilter = {
  $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
};

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function badRequest(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function normalizePayload(body) {
  const name = String(body?.name || "").trim();
  const mainProduct = String(body?.mainProduct || "").trim();
  const mainPackLabel = String(body?.mainPackLabel || "").trim();
  const membersIn = Array.isArray(body?.members) ? body.members : [];

  if (!name) throw badRequest("Group name is required");
  if (name.length > 80) throw badRequest("Group name is too long");
  if (!mongoose.isValidObjectId(mainProduct)) {
    throw badRequest("Select main product");
  }
  if (!mainPackLabel) {
    throw badRequest("Enter a pack label for the main product, for example 1 kg");
  }
  if (mainPackLabel.length > 40) throw badRequest("Pack label is too long");
  if (membersIn.length === 0) throw badRequest("Add at least one sub-product");

  const seen = new Set();
  const members = membersIn.map((member) => {
    const product = String(member?.product || "").trim();
    const percentOfMain = Number(member?.percentOfMain);
    const packLabel = String(member?.packLabel || "").trim();

    if (!mongoose.isValidObjectId(product)) {
      throw badRequest("Select a valid sub-product");
    }
    if (product === mainProduct) {
      throw badRequest("Main product cannot also be a sub-product");
    }
    if (seen.has(product)) throw badRequest("Each product can be added only once");
    seen.add(product);
    if (!Number.isFinite(percentOfMain) || percentOfMain <= 0) {
      throw badRequest("Enter a percent greater than 0 for each sub-product");
    }
    if (percentOfMain > 10000) throw badRequest("Percent is too large");
    if (!packLabel) {
      throw badRequest("Enter a pack label for each sub-product, for example 500 gm");
    }
    if (packLabel.length > 40) throw badRequest("Pack label is too long");

    return {
      product,
      percentOfMain: Math.round(percentOfMain * 100) / 100,
      packLabel,
    };
  });

  return {
    name,
    mainProduct,
    mainPackLabel,
    members,
    applyPrices: body?.applyPrices !== false,
  };
}

async function assertProductsExist(ids) {
  const found = await Product.find({
    _id: { $in: ids },
    ...activeProductFilter,
  }).select("_id");
  if (found.length !== ids.length) {
    throw badRequest("One or more products were not found");
  }
}

async function assertProductsAreFree(ids, exceptGroupId) {
  const filter = {
    $or: [{ mainProduct: { $in: ids } }, { "members.product": { $in: ids } }],
  };
  if (exceptGroupId) filter._id = { $ne: exceptGroupId };

  const clash = await ProductGroup.findOne(filter)
    .select("name")
    .lean();
  if (clash) {
    throw badRequest(
      `A product in this group is already used in "${clash.name}"`,
    );
  }
}

function populateGroup(query) {
  return query
    .populate("mainProduct", PRODUCT_FIELDS)
    .populate("members.product", PRODUCT_FIELDS);
}

async function loadGroup(id) {
  return populateGroup(ProductGroup.findById(id));
}

exports.createProductGroup = async (req, res) => {
  try {
    const payload = normalizePayload(req.body);
    const ids = [payload.mainProduct, ...payload.members.map((m) => m.product)];
    await assertProductsExist(ids);
    await assertProductsAreFree(ids);

    const group = await ProductGroup.create({
      name: payload.name,
      mainProduct: payload.mainProduct,
      mainPackLabel: payload.mainPackLabel,
      members: payload.members,
      createdBy: req.user?.userName || "system",
      updatedBy: req.user?.userName || "system",
    });

    let applyResult = null;
    if (payload.applyPrices) {
      applyResult = await applyGroupPrices(group, req.user?.userName);
    }

    const saved = await loadGroup(group._id);
    res.status(201).json({ data: saved, applyResult });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(400).json({
        error: "This main product already has a product group",
      });
    }
    res.status(err.status || 400).json({ error: err.message });
  }
};

exports.getProductGroups = async (req, res) => {
  try {
    const page = Number(req.query.page) > 0 ? Number(req.query.page) : 1;
    const limit = Number(req.query.limit) > 0 ? Number(req.query.limit) : 50;
    const skip = (page - 1) * limit;
    const q = String(req.query.q || "").trim();
    const filter = {};

    if (q) {
      const regex = new RegExp(escapeRegex(q), "i");
      const nameOr = [{ name: regex }, { secondName: regex }];
      if (/^\d+$/.test(q)) nameOr.push({ barcode: Number(q) });
      const productFilter = {
        $and: [activeProductFilter, { $or: nameOr }],
      };
      const products = await Product.find(productFilter).select("_id").limit(100);
      const productIds = products.map((p) => p._id);
      filter.$or = [
        { name: regex },
        { mainPackLabel: regex },
        { "members.packLabel": regex },
        { mainProduct: { $in: productIds } },
        { "members.product": { $in: productIds } },
      ];
    }

    const [groups, total] = await Promise.all([
      populateGroup(
        ProductGroup.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit),
      ),
      ProductGroup.countDocuments(filter),
    ]);

    res.json({
      data: groups,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.getProductGroupById = async (req, res) => {
  try {
    const group = await loadGroup(req.params.id);
    if (!group) return res.status(404).json({ error: "Product group not found" });
    res.json({ data: group });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.updateProductGroup = async (req, res) => {
  try {
    const existing = await ProductGroup.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: "Product group not found" });

    const payload = normalizePayload(req.body);
    const ids = [payload.mainProduct, ...payload.members.map((m) => m.product)];
    await assertProductsExist(ids);
    await assertProductsAreFree(ids, existing._id);

    existing.name = payload.name;
    existing.mainProduct = payload.mainProduct;
    existing.mainPackLabel = payload.mainPackLabel;
    existing.members = payload.members;
    existing.updatedBy = req.user?.userName || "system";
    await existing.save();

    let applyResult = null;
    if (payload.applyPrices) {
      applyResult = await applyGroupPrices(existing, req.user?.userName);
    }

    const saved = await loadGroup(existing._id);
    res.json({ data: saved, applyResult });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(400).json({
        error: "This main product already has a product group",
      });
    }
    res.status(err.status || 400).json({ error: err.message });
  }
};

exports.deleteProductGroup = async (req, res) => {
  try {
    const deleted = await ProductGroup.findByIdAndDelete(req.params.id);
    if (!deleted) return res.status(404).json({ error: "Product group not found" });
    res.json({ message: "Product group deleted" });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};

exports.applyProductGroupPrices = async (req, res) => {
  try {
    const group = await ProductGroup.findById(req.params.id);
    if (!group) return res.status(404).json({ error: "Product group not found" });
    const applyResult = await applyGroupPrices(group, req.user?.userName);
    res.json({ applyResult });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
};
