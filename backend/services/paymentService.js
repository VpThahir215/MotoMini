
import mongoose from "mongoose";
import Product from "../models/productModel.js";
import Order from "../models/orderModel.js";
import razorpay from "../config/razorpay.js";
import { generateRequestHash } from "../utils/generateRequestHash.js";
import Idempotency from "../models/idempotencyModel.js";
import clearProductCache from "../utils/clearProductCache.js";

const ONLINE_PAYMENT_METHODS = ["upi", "card", "bank", "razorpay"];

const createHttpError = (message, statusCode) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
};

export const createRazorpayOrder = async (
    userId,
    products,
    customer,
    idempotencyKey,
    paymentMethod = "razorpay"
) => {
    const normalizedPaymentMethod = ONLINE_PAYMENT_METHODS.includes(paymentMethod)
        ? paymentMethod
        : "razorpay";

    // 1. Generate request fingerprint
    // Includes products AND customer details
    const requestHash = generateRequestHash(products, customer);

    // 2. Check existing idempotency record
    const existingRequest = await Idempotency.findOne({
        user: userId,
        key: idempotencyKey
    });

    if (existingRequest) {

        if (existingRequest.requestHash !== requestHash) {
            throw createHttpError(
                "Idempotency key reused with different request",
                409
            );
        }

        if (existingRequest.status === "Completed") {
            return existingRequest.response;
        }

        if (existingRequest.status === "Processing") {
            throw createHttpError(
                "Payment request is already processing",
                409
            );
        }

        if (existingRequest.status === "Failed") {
            throw createHttpError(
                "Previous payment request failed",
                409
            );
        }
    }

    // 3. Validate products and calculate total (do NOT deduct stock before payment capture)
    let totalAmount = 0;
    const orderProducts = [];

    for (const item of products) {

        const quantity = Number(item.quantity);

        if (!Number.isInteger(quantity) || quantity < 1) {
            throw createHttpError("Invalid quantity", 400);
        }

        const product = await Product.findOne({
            _id: item.productId,
            isDeleted: false
        });

        if (!product) {
            throw createHttpError("Product not found", 404);
        }

        if (product.stock < quantity) {
            throw createHttpError(
                `Insufficient stock for ${product.name}`,
                409
            );
        }

        totalAmount += product.price * quantity;

        // Save product snapshot for the order
        orderProducts.push({
            product: product._id,
            name: product.name,
            brand: product.brand,
            category: product.category,
            price: product.price,
            image: product.image?.url || product.image,
            description: product.description,
            quantity
        });
    }

    totalAmount = Math.round(totalAmount);

    // 4. Create Processing idempotency record
    let idempotencyRecord;

    try {
        idempotencyRecord = await Idempotency.create({
            user: userId,
            key: idempotencyKey,
            requestHash,
            status: "Processing"
        });

    } catch (error) {

        if (error.code === 11000) {
            throw createHttpError(
                "This payment request is already being processed",
                409
            );
        }

        throw error;
    }

    try {

        // 5. Create Razorpay order
        const razorpayOrder = await razorpay.orders.create({
            amount: Math.round(totalAmount * 100),
            currency: "INR",
            receipt: `receipt_${idempotencyRecord._id}`
        });

        // 6. Create pending MotoMini order with stockDeducted: false
        const motoMiniOrder = await Order.create({
            user: userId,

            customer: {
                name: customer.name.trim(),
                email: customer.email.trim(),
                phone: customer.phone.trim(),
                address: customer.address.trim(),
                city: customer.city.trim(),
                state: customer.state.trim(),
                pinCode: customer.pinCode.trim(),
                country: customer.country.trim()
            },

            paymentMethod: normalizedPaymentMethod,
            paymentStatus: "Pending",
            stockDeducted: false,

            razorpayOrderId: razorpayOrder.id,

            products: orderProducts,

            subtotal: totalAmount,
            total: totalAmount,

            status: "Pending"
        });

        // 7. Store both order references in idempotency response
        const response = {
            ...razorpayOrder,
            motoMiniOrderId: motoMiniOrder._id
        };

        idempotencyRecord.status = "Completed";
        idempotencyRecord.razorpayOrderId = razorpayOrder.id;
        idempotencyRecord.response = response;

        await idempotencyRecord.save();

        // 8. Return Razorpay details to frontend
        return response;

    } catch (error) {

        // Mark request as failed
        idempotencyRecord.status = "Failed";
        await idempotencyRecord.save();

        throw error;
    }
};

// Atomically confirm an online order and deduct stock exactly once inside a transaction.
// Safe against duplicate verification calls, concurrent webhook + verify requests,
// failed payments, and abandoned checkouts (where stock was never deducted).
export const confirmPaidOrderAndDeductStock = async ({
    orderId,
    razorpayPaymentId
}) => {
    const session = await mongoose.startSession();
    let result;
    let didDeductStock = false;

    try {
        await session.withTransaction(async () => {
            const currentOrder = await Order.findById(orderId).session(session);

            if (!currentOrder) {
                throw createHttpError("MotoMini order not found", 404);
            }

            if (currentOrder.paymentStatus === "Refunded") {
                result = { refunded: true, alreadyVerified: false, order: currentOrder };
                return;
            }

            if (currentOrder.paymentStatus === "Paid") {
                if (currentOrder.razorpayPaymentId !== razorpayPaymentId) {
                    throw createHttpError(
                        "Order has already been paid with a different payment",
                        409
                    );
                }

                // Backfill stock deduction only if an older Paid order somehow lacked it
                if (!currentOrder.stockDeducted) {
                    for (const item of currentOrder.products) {
                        const updatedProduct = await Product.findOneAndUpdate(
                            {
                                _id: item.product,
                                stock: { $gte: item.quantity },
                                isDeleted: false
                            },
                            { $inc: { stock: -item.quantity } },
                            { new: true, session }
                        );

                        if (!updatedProduct) {
                            throw createHttpError(
                                `Insufficient stock for ${item.name || "product"}`,
                                409
                            );
                        }
                    }

                    currentOrder.stockDeducted = true;
                    await currentOrder.save({ session });
                    didDeductStock = true;
                }

                result = { alreadyVerified: true, refunded: false, order: currentOrder };
                return;
            }

            // Transition Pending -> Paid and deduct stock atomically
            const updatedOrder = await Order.findOneAndUpdate(
                {
                    _id: orderId,
                    paymentStatus: "Pending",
                    stockDeducted: { $ne: true }
                },
                {
                    $set: {
                        paymentStatus: "Paid",
                        razorpayPaymentId,
                        stockDeducted: true
                    }
                },
                {
                    new: true,
                    session
                }
            );

            if (!updatedOrder) {
                throw createHttpError("Order payment status has changed", 409);
            }

            for (const item of updatedOrder.products) {
                const updatedProduct = await Product.findOneAndUpdate(
                    {
                        _id: item.product,
                        stock: { $gte: item.quantity },
                        isDeleted: false
                    },
                    {
                        $inc: { stock: -item.quantity }
                    },
                    {
                        new: true,
                        session
                    }
                );

                if (!updatedProduct) {
                    throw createHttpError(
                        `Insufficient stock for ${item.name || "product"}`,
                        409
                    );
                }
            }

            didDeductStock = true;
            result = { alreadyVerified: false, refunded: false, order: updatedOrder };
        });

        if (didDeductStock) {
            await clearProductCache().catch(() => {});
        }

        return result;
    } finally {
        await session.endSession();
    }
};
