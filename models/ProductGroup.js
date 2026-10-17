const mongoose = require("mongoose");

const memberSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    percentOfMain: { type: Number, required: true, min: 0.01 },
    packLabel: { type: String, required: true, trim: true, maxlength: 40 },
  },
  { _id: true },
);

const productGroupSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    mainProduct: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
    },
    mainPackLabel: { type: String, required: true, trim: true, maxlength: 40 },
    members: {
      type: [memberSchema],
      validate: {
        validator: (value) => Array.isArray(value) && value.length > 0,
        message: "Add at least one sub-product",
      },
    },
    createdBy: { type: String },
    updatedBy: { type: String },
  },
  { timestamps: true },
);

productGroupSchema.index({ mainProduct: 1 }, { unique: true });
productGroupSchema.index({ "members.product": 1 });
productGroupSchema.index({ name: 1 });

module.exports = mongoose.model("ProductGroup", productGroupSchema);
