import express from "express";
import {
  createPaymentOrder,
  verifyPayment
} from "../controllers/paymentController.js";

import authMiddleware from "../middleware/authMiddleware.js";

const paymentRouter = express.Router();

// Create Razorpay order
paymentRouter.post(
  "/create-order",
  authMiddleware,
  createPaymentOrder
);

// Verify successful Razorpay payment
paymentRouter.post(
  "/verify",
  authMiddleware,
  verifyPayment
);

export default paymentRouter;