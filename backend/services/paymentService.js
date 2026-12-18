
import mongoose from "mongoose";
import Product from "../models/productModel.js";
import Order from "../models/orderModel.js";
import razorpay, { getRazorpayConfigStatus } from "../config/razorpay.js";
import { generateRequestHash } from "../utils/generateRequestHash.js";
import Idempotency from "../models/idempotencyModel.js";
import clearProductCache from "../utils/clearProductCache.js";

const ONLINE_PAYMENT_METHODS = ["upi", "card", "bank", "razorpay"];
const PROCESSING_LEASE_MS = 2 * 60 * 1000;

const createHttpError = (message, statusCode) => {
    const error = new Error(message);
    error.statusCode = statusCode;
    return error;
};

const normalizePaymentCreationError = (error) => {
    const { keyMode } = getRazorpayConfigStatus();

    // Razorpay SDK wraps HTTP errors as { statusCode, error: { code, description } }
    if (error?.error?.description) {
        if (error.statusCode === 401 || error.statusCode === 403) {
            console.error("Razorpay Gateway Auth Error:", {
                statusCode: error.statusCode,
                code: error.error.code,
                description: error.error.description,
                keyMode
            });
            return createHttpError(
                "Payment gateway authentication failed. Please verify Razorpay API keys and Test/Live mode.",
                502
            );
        }

        if (error.statusCode === 400 || error.statusCode === 422) {
            console.error("Razorpay Validation Error:", {
                statusCode: error.statusCode,
                code: error.error.code,
                description: error.error.description
            });
            return createHttpError(error.error.description, 400);
        }

        console.error("Razorpay Gateway Error:", {
            statusCode: error.statusCode,
            code: error.error.code,
            description: error.error.description
        });
        const statusCode =
            error.statusCode && error.statusCode >= 500 && error.statusCode < 600
                ? error.statusCode
                : 502;
        return createHttpError(error.error.description, statusCode);
    }

    // Razorpay SDK v2.9.x throws a TypeError in normalizeError() when err.response is undefined (network failure)
    if (
        error instanceof TypeError ||
        error?.code === "ECONNREFUSED" ||
        error?.code === "ETIMEDOUT" ||
        error?.code === "ENOTFOUND"
    ) {
        console.error("Razorpay Network Error:", {
            name: error?.name,
            code: error?.code
        });
        return createHttpError(
            "Unable to reach Razorpay payment gateway. Please try again.",
            502
        );
    }

    if (error?.statusCode && error?.message) {
        return error;
    }

    if (error?.message) {
        return createHttpError(error.message, error.statusCode || 500);
    }

    return createHttpError("Unable to create payment order. Please try again.", 502);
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

    const lockThreshold = new Date(Date.now() - PROCESSING_LEASE_MS);

    if (existingRequest) {
        if (existingRequest.requestHash !== requestHash) {
            throw createHttpError(
                "Idempotency key reused with different request",
                409
            );
        }

        if (existingRequest.status === "Completed" && existingRequest.response) {
            return existingRequest.response;
        }

        const isActiveProcessing =
            existingRequest.status === "Processing" &&
            existingRequest.processingStartedAt &&
            existingRequest.processingStartedAt > lockThreshold;

        if (isActiveProcessing) {
            throw createHttpError(
                "Payment request is already processing",
                409
            );
        }

        if (existingRequest.status === "Failed" && existingRequest.retryable === false) {
            throw createHttpError(
                existingRequest.errorMessage || "Payment request cannot be retried",
                400
            );
        }
    }

    // 3. Validate products and calculate total BEFORE acquiring the idempotency lock
    // so validation or stock errors do not poison the idempotency key.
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

    if (totalAmount < 1) {
        throw createHttpError("Order total must be at least 1 INR", 400);
    }

    // 4. Atomically acquire or reclaim the Processing idempotency lock
    let idempotencyRecord = null;

    if (existingRequest) {
        idempotencyRecord = await Idempotency.findOneAndUpdate(
            {
                user: userId,
                key: idempotencyKey,
                requestHash,
                $or: [
                    { status: "Failed", retryable: { $ne: false } },
                    { status: "Processing", processingStartedAt: { $lte: lockThreshold } },
                    { status: "Processing", processingStartedAt: null }
                ]
            },
            {
                $set: {
                    status: "Processing",
                    processingStartedAt: new Date(),
                    errorMessage: null
                }
            },
            { new: true }
        );

        if (!idempotencyRecord) {
            const latest = await Idempotency.findOne({
                user: userId,
                key: idempotencyKey
            });

            if (latest?.requestHash !== requestHash) {
                throw createHttpError(
                    "Idempotency key reused with different request",
                    409
                );
            }

            if (latest?.status === "Completed" && latest.response) {
                return latest.response;
            }

            throw createHttpError(
                "This payment request is already being processed",
                409
            );
        }
    } else {
        try {
            idempotencyRecord = await Idempotency.create({
                user: userId,
                key: idempotencyKey,
                requestHash,
                status: "Processing",
                processingStartedAt: new Date(),
                retryable: true
            });
        } catch (error) {
            if (error.code === 11000) {
                const latest = await Idempotency.findOne({
                    user: userId,
                    key: idempotencyKey
                });

                if (latest?.requestHash !== requestHash) {
                    throw createHttpError(
                        "Idempotency key reused with different request",
                        409
                    );
                }

                if (latest?.status === "Completed" && latest.response) {
                    return latest.response;
                }

                throw createHttpError(
                    "This payment request is already being processed",
                    409
                );
            }

            throw error;
        }
    }

    try {

        // 5. Recover existing Razorpay order from a partial failure, or create one
        let razorpayOrder = idempotencyRecord.razorpayOrder;

        if (!razorpayOrder?.id && idempotencyRecord.razorpayOrderId) {
            razorpayOrder = await razorpay.orders.fetch(
                idempotencyRecord.razorpayOrderId
            );
        }

        if (!razorpayOrder?.id) {
            const configStatus = getRazorpayConfigStatus();

            if (!configStatus.hasKeyId || !configStatus.hasKeySecret) {
                console.error("Razorpay Config Error:", {
                    hasKeyId: configStatus.hasKeyId,
                    hasKeySecret: configStatus.hasKeySecret
                });
                throw createHttpError(
                    "Payment gateway credentials are not configured on the server.",
                    502
                );
            }

            if (!configStatus.isValidKeyPrefix) {
                console.error("Razorpay Config Error: Invalid key ID prefix");
                throw createHttpError(
                    "Payment gateway key configuration is invalid on the server.",
                    502
                );
            }

            razorpayOrder = await razorpay.orders.create({
                amount: Math.round(totalAmount * 100),
                currency: "INR",
                receipt: `receipt_${idempotencyRecord._id}`
            });

            // Persist Razorpay order immediately so any subsequent DB error can recover without creating a second Razorpay order
            await Idempotency.updateOne(
                { _id: idempotencyRecord._id },
                {
                    $set: {
                        razorpayOrderId: razorpayOrder.id,
                        razorpayOrder
                    }
                }
            );
        }

        // 6. Reuse existing pending order if a previous DB save succeeded, else create it
        let motoMiniOrder = await Order.findOne({
            razorpayOrderId: razorpayOrder.id
        });

        if (!motoMiniOrder) {
            try {
                motoMiniOrder = await Order.create({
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
            } catch (orderError) {
                if (orderError.code === 11000) {
                    motoMiniOrder = await Order.findOne({
                        razorpayOrderId: razorpayOrder.id
                    });
                } else {
                    throw orderError;
                }
            }
        }

        if (!motoMiniOrder) {
            throw createHttpError("Failed to create MotoMini order", 500);
        }

        // 7. Store both order references in idempotency response and mark Completed
        const response = {
            ...razorpayOrder,
            motoMiniOrderId: motoMiniOrder._id
        };

        await Idempotency.updateOne(
            { _id: idempotencyRecord._id },
            {
                $set: {
                    status: "Completed",
                    razorpayOrderId: razorpayOrder.id,
                    razorpayOrder,
                    response,
                    retryable: false,
                    errorMessage: null
                }
            }
        );

        // 8. Return Razorpay details to frontend
        return response;

    } catch (error) {
        const normalizedError = normalizePaymentCreationError(error);

        try {
            await Idempotency.updateOne(
                { _id: idempotencyRecord._id },
                {
                    $set: {
                        status: "Failed",
                        retryable: true,
                        errorMessage: normalizedError.message
                    }
                }
            );
        } catch (saveError) {
            console.error("Failed to update idempotency record:", saveError.message);
        }

        throw normalizedError;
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
