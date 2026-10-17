const express = require("express");
const router = express.Router();
const productGroupController = require("../controllers/productGroupController");
const { auth } = require("../middleware/auth");

router.use(auth);

router.get("/", productGroupController.getProductGroups);
router.post("/", productGroupController.createProductGroup);
router.get("/:id", productGroupController.getProductGroupById);
router.put("/:id", productGroupController.updateProductGroup);
router.delete("/:id", productGroupController.deleteProductGroup);
router.post("/:id/apply-prices", productGroupController.applyProductGroupPrices);

module.exports = router;
