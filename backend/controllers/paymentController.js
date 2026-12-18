
import {
    createRazorpayOrder,
    confirmPaidOrderAndDeductStock
} from "../services/paymentService.js";
import Order from "../models/orderModel.js";
import razorpay, { sanitizeEnvValue } from "../config/razorpay.js";
import { verifyRazorpaySignature } from "../utils/verifyRazorpaySignature.js";

// Create Razorpay order
export const createPaymentOrder = async (req, res, next) => {
    try {
        const { products, customer, paymentMethod } = req.body;

        const userId = req.user.id;
        const idempotencyKey = req.headers["idempotency-key"];

        if (!idempotencyKey) {
            return res.status(400).json({
                success: false,
                message: "Idempotency key is required"
            });
        }

        if (!Array.isArray(products) || products.length === 0) {
            return res.status(400).json({
                success: false,
                message: "Products are required"
            });
        }

        if (!customer || typeof customer !== "object") {
            return res.status(400).json({
                success: false,
                message: "Customer details are required"
            });
        }

        const requiredFields = [
            "name",
            "email",
            "phone",
            "address",
            "city",
            "state",
            "pinCode",
            "country"
        ];

        for (const field of requiredFields) {
            if (
                typeof customer[field] !== "string" ||
                !customer[field].trim()
            ) {
                return res.status(400).json({
                    success: false,
                    message: `${field} is required`
                });
            }
        }

        const razorpayOrder = await createRazorpayOrder(
            userId,
            products,
            customer,
            idempotencyKey,
            paymentMethod
        );

        return res.status(201).json({
            success: true,
            message: "Razorpay order created successfully",
            order: razorpayOrder,
            key: sanitizeEnvValue(process.env.RAZORPAY_KEY_ID)
        });

    } catch (error) {
        next(error);
    }
};


// Verify Razorpay payment
export const verifyPayment = async (req, res, next) => {
    try {
        const {
            razorpay_order_id,
            razorpay_payment_id,
            razorpay_signature
        } = req.body;

        const userId = req.user.id;

        // 1. Validate callback data
        if (
            !razorpay_order_id ||
            !razorpay_payment_id ||
            !razorpay_signature
        ) {
            return res.status(400).json({
                success: false,
                message: "Payment verification details are required"
            });
        }

        // 2. Verify Razorpay signature
        const isValidSignature = verifyRazorpaySignature(
            razorpay_order_id,
            razorpay_payment_id,
            razorpay_signature
        );

        if (!isValidSignature) {
            return res.status(400).json({
                success: false,
                message: "Invalid payment signature"
            });
        }

        // 3. Find the user's MotoMini order
        const order = await Order.findOne({
            user: userId,
            razorpayOrderId: razorpay_order_id
        });

        if (!order) {
            return res.status(404).json({
                success: false,
                message: "MotoMini order not found"
            });
        }

        // 4. Handle repeated verification or refunded status safely
        if (order.paymentStatus === "Refunded") {
            return res.status(409).json({
                success: false,
                message: "This order has been refunded"
            });
        }

        if (order.paymentStatus === "Paid") {
            if (order.razorpayPaymentId === razorpay_payment_id && order.stockDeducted) {
                return res.status(200).json({
                    success: true,
                    message: "Payment already verified",
                    orderId: order._id
                });
            }

            if (order.razorpayPaymentId !== razorpay_payment_id) {
                return res.status(409).json({
                    success: false,
                    message: "This order has already been paid"
                });
            }
        }

        // 5. Fetch payment directly from Razorpay
        let payment;
        try {
            payment = await razorpay.payments.fetch(
                razorpay_payment_id
            );
        } catch (razorpayError) {
            if (razorpayError?.statusCode === 401 || razorpayError?.statusCode === 403) {
                console.error("Razorpay Verify Auth Error:", {
                    statusCode: razorpayError.statusCode,
                    code: razorpayError.error?.code,
                    description: razorpayError.error?.description
                });
                return res.status(502).json({
                    success: false,
                    message: "Payment gateway authentication failed. Please verify Razorpay API keys."
                });
            }

            if (razorpayError?.statusCode === 400 || razorpayError?.statusCode === 404) {
                return res.status(razorpayError.statusCode).json({
                    success: false,
                    message:
                        razorpayError?.error?.description ||
                        "Invalid Razorpay payment reference"
                });
            }

            return res.status(502).json({
                success: false,
                message:
                    razorpayError?.error?.description ||
                    "Unable to reach Razorpay to verify payment"
            });
        }

        // 6. Confirm payment ID and order ID match
        if (
            payment.id !== razorpay_payment_id ||
            payment.order_id !== razorpay_order_id
        ) {
            return res.status(400).json({
                success: false,
                message: "Payment does not belong to this order"
            });
        }

        // 7. Check actual payment status
        if (payment.status !== "captured") {
            return res.status(400).json({
                success: false,
                message: "Payment has not been captured"
            });
        }

        // 8. Verify amount and currency
        const expectedAmount = Math.round(order.total * 100);

        if (
            payment.amount !== expectedAmount ||
            payment.currency !== "INR"
        ) {
            return res.status(400).json({
                success: false,
                message: "Payment amount or currency mismatch"
            });
        }

        // 9. Atomically mark order Paid and deduct stock inside a MongoDB transaction
        const result = await confirmPaidOrderAndDeductStock({
            orderId: order._id,
            razorpayPaymentId: razorpay_payment_id
        });

        if (result.refunded) {
            return res.status(409).json({
                success: false,
                message: "This order has been refunded"
            });
        }

        return res.status(200).json({
            success: true,
            message: result.alreadyVerified
                ? "Payment already verified"
                : "Payment verified successfully",
            orderId: result.order._id
        });

    } catch (error) {
        next(error);
    }
};
