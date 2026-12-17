
import Product from "../models/productModel.js";
import Order from "../models/orderModel.js";
import razorpay from "../config/razorpay.js";
import { generateRequestHash } from "../utils/generateRequestHash.js";
import Idempotency from "../models/idempotencyModel.js";

export const createRazorpayOrder = async (
    userId,
    products,
    customer,
    idempotencyKey
) => {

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
            throw new Error(
                "Idempotency key reused with different request"
            );
        }

        if (existingRequest.status === "Completed") {
            return existingRequest.response;
        }

        if (existingRequest.status === "Processing") {
            throw new Error(
                "Payment request is already processing"
            );
        }

        if (existingRequest.status === "Failed") {
            throw new Error(
                "Previous payment request failed"
            );
        }
    }

    // 3. Validate products and calculate total
    let totalAmount = 0;
    const orderProducts = [];

    for (const item of products) {

        const quantity = Number(item.quantity);

        if (!Number.isInteger(quantity) || quantity < 1) {
            throw new Error("Invalid quantity");
        }

        const product = await Product.findOne({
            _id: item.productId,
            isDeleted: false
        });

        if (!product) {
            throw new Error("Product not found");
        }

        if (product.stock < quantity) {
            throw new Error(
                `Insufficient stock for ${product.name}`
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
            throw new Error(
                "This payment request is already being processed"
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

        // 6. Create pending MotoMini order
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

            paymentMethod: "razorpay",
            paymentStatus: "Pending",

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
