
import { createRazorpayOrder } from "../services/paymentService.js";
import Order from "../models/orderModel.js";
import razorpay from "../config/razorpay.js";
import { verifyRazorpaySignature } from "../utils/verifyRazorpaySignature.js";

// Create Razorpay order
export const createPaymentOrder = async (req, res, next) => {
    try {
        const { products, customer } = req.body;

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
            idempotencyKey
        );

        return res.status(201).json({
            success: true,
            message: "Razorpay order created successfully",
            order: razorpayOrder,
            key: process.env.RAZORPAY_KEY_ID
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

        // 4. Handle repeated verification safely
        if (order.paymentStatus === "Paid") {
            if (order.razorpayPaymentId === razorpay_payment_id) {
                return res.status(200).json({
                    success: true,
                    message: "Payment already verified",
                    orderId: order._id
                });
            }

            return res.status(409).json({
                success: false,
                message: "This order has already been paid"
            });
        }

        // 5. Fetch payment directly from Razorpay
        const payment = await razorpay.payments.fetch(
            razorpay_payment_id
        );

        // 6. Confirm payment belongs to this Razorpay order
        if (payment.order_id !== razorpay_order_id) {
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

        // 9. Update order only if it is still pending
        const updatedOrder = await Order.findOneAndUpdate(
            {
                _id: order._id,
                paymentStatus: "Pending"
            },
            {
                $set: {
                    paymentStatus: "Paid",
                    razorpayPaymentId: razorpay_payment_id
                }
            },
            {
                new: true
            }
        );

        // 10. Handle concurrent verification requests
        if (!updatedOrder) {
            const latestOrder = await Order.findById(order._id);

            if (
                latestOrder?.paymentStatus === "Paid" &&
                latestOrder.razorpayPaymentId === razorpay_payment_id
            ) {
                return res.status(200).json({
                    success: true,
                    message: "Payment already verified",
                    orderId: latestOrder._id
                });
            }

            return res.status(409).json({
                success: false,
                message: "Order payment status has changed"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Payment verified successfully",
            orderId: updatedOrder._id
        });

    } catch (error) {
        next(error);
    }
};
