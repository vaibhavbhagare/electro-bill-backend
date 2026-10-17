const Product = require("../models/Product");
const ProductGroup = require("../models/ProductGroup");

function roundRupee(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

const PACK_RE =
  /(\d+(?:\.\d+)?)\s*(kilograms?|kilos?|kgs?|grams?|gms?|gm|mg|millilitres?|milliliters?|mls?|litres?|liters?|ltrs?|ltr|kg|g|l)\b/gi;

function parsePackSize(name) {
  const matches = [...String(name || "").matchAll(PACK_RE)];
  if (matches.length === 0) return null;
  const last = matches[matches.length - 1];
  const amount = Number(last[1]);
  const unit = String(last[2] || "").toLowerCase();
  if (!Number.isFinite(amount) || amount <= 0) return null;

  if (/^(kilograms?|kilos?|kgs?|kg)$/.test(unit)) {
    return { base: amount * 1000, kind: "weight" };
  }
  if (/^(grams?|gms?|gm|g)$/.test(unit)) {
    return { base: amount, kind: "weight" };
  }
  if (unit === "mg") {
    return { base: amount / 1000, kind: "weight" };
  }
  if (/^(litres?|liters?|ltrs?|ltr|l)$/.test(unit)) {
    return { base: amount * 1000, kind: "volume" };
  }
  if (/^(millilitres?|milliliters?|mls?|ml)$/.test(unit)) {
    return { base: amount, kind: "volume" };
  }
  return null;
}

/** Weight or volume share of the main pack. 500 gm of 1 kg is 50. */
function suggestPercentOfMain(mainName, memberName) {
  const main = parsePackSize(mainName);
  const member = parsePackSize(memberName);
  if (!main || !member || main.kind !== member.kind || main.base <= 0) {
    return null;
  }
  return Math.round((member.base / main.base) * 100 * 100) / 100;
}

/**
 * MRP, SP1, and SP2 use the sell percent the user set.
 * Purchase price uses the pack weight / volume share when known
 * (500 gm of 1 kg → 50%), otherwise the sell percent.
 */
function pricesFromMain(main, sellPercentOfMain, purchasePercentOfMain) {
  const sellFactor = Number(sellPercentOfMain) / 100;
  const purchaseFactor =
    purchasePercentOfMain != null && Number.isFinite(Number(purchasePercentOfMain))
      ? Number(purchasePercentOfMain) / 100
      : sellFactor;

  let mrp = roundRupee(Number(main?.mrp) * sellFactor);
  let purchasePrice = roundRupee(Number(main?.purchasePrice) * purchaseFactor);
  let sellingPrice1 = roundRupee(Number(main?.sellingPrice1) * sellFactor);
  let sellingPrice2 = roundRupee(Number(main?.sellingPrice2) * sellFactor);

  if (mrp === 0) {
    return { mrp: 0, purchasePrice: 0, sellingPrice1: 0, sellingPrice2: 0 };
  }
  if (sellingPrice1 > mrp) sellingPrice1 = mrp;
  if (sellingPrice2 > mrp) sellingPrice2 = mrp;

  let purchaseCap = mrp;
  if (sellingPrice1 > 0) purchaseCap = Math.min(purchaseCap, sellingPrice1);
  if (sellingPrice2 > 0) purchaseCap = Math.min(purchaseCap, sellingPrice2);
  if (purchasePrice > purchaseCap) purchasePrice = purchaseCap;

  return { mrp, purchasePrice, sellingPrice1, sellingPrice2 };
}

const activeProductFilter = {
  $or: [{ deletedAt: null }, { deletedAt: { $exists: false } }],
};

async function applyGroupPrices(group, updatedBy) {
  const mainId = group.mainProduct?._id || group.mainProduct;
  const main = await Product.findOne({
    _id: mainId,
    ...activeProductFilter,
  }).lean();
  if (!main) {
    throw new Error("Main product not found");
  }

  const products = [];
  for (const member of group.members || []) {
    const memberId = member.product?._id || member.product;
    const memberProduct = await Product.findOne({
      _id: memberId,
      ...activeProductFilter,
    }).lean();
    if (!memberProduct) continue;

    const weightPercent = suggestPercentOfMain(main.name, memberProduct.name);
    const prices = pricesFromMain(
      main,
      member.percentOfMain,
      weightPercent ?? member.percentOfMain,
    );
    const saved = await Product.findByIdAndUpdate(
      memberId,
      {
        $set: {
          ...prices,
          updatedBy: updatedBy || "system",
          isSynced: false,
        },
      },
      { new: true },
    );
    if (!saved) continue;
    products.push({
      _id: saved._id,
      name: saved.name,
      barcode: saved.barcode,
      mrp: saved.mrp,
      purchasePrice: saved.purchasePrice,
      sellingPrice1: saved.sellingPrice1,
      sellingPrice2: saved.sellingPrice2,
      percentOfMain: member.percentOfMain,
      packLabel: member.packLabel || "",
    });
  }

  return { updated: products.length, products };
}

async function applyPricesForMainProduct(productId, updatedBy) {
  const group = await ProductGroup.findOne({ mainProduct: productId });
  if (!group) return null;
  return applyGroupPrices(group, updatedBy);
}

async function detachProductFromGroups(productId) {
  const removedMain = await ProductGroup.deleteMany({ mainProduct: productId });
  await ProductGroup.updateMany(
    { "members.product": productId },
    { $pull: { members: { product: productId } } },
  );
  const removedEmpty = await ProductGroup.deleteMany({ members: { $size: 0 } });
  return {
    groupsRemoved: (removedMain.deletedCount || 0) + (removedEmpty.deletedCount || 0),
  };
}

module.exports = {
  roundRupee,
  parsePackSize,
  suggestPercentOfMain,
  pricesFromMain,
  applyGroupPrices,
  applyPricesForMainProduct,
  detachProductFromGroups,
};
