
import mongoose from "mongoose";

const orderSchema = new mongoose.Schema({

    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },

    customer: {
        name: { type: String, required: true },
        email: { type: String, required: true },
        phone: { type: String, required: true },
        address: { type: String, required: true },
        city: { type: String, required: true },
        state: { type: String, required: true },
        pinCode: { type: String, required: true },
        country: { type: String, required: true }
    },

    paymentMethod: {
        type: String,
        enum: ["cod", "upi", "card", "bank", "razorpay"],
        required: true
    },

    // Payment status is separate from order status
    paymentStatus: {
        type: String,
        enum: ["Pending", "Paid", "Failed", "Refunded"],
        default: "Pending"
    },

    // Tracks whether product stock has been deducted for this order
    stockDeducted: {
        type: Boolean,
        default: false
    },

    // Razorpay transaction details
    razorpayOrderId: {
        type: String,
        unique: true,
        sparse: true
    },

    razorpayPaymentId: {
        type: String,
        unique: true,
        sparse: true
    },

    products: [
        {
            product: {
                type: mongoose.Schema.Types.ObjectId,
                ref: "Product",
                required: true
            },
            name: String,
            brand: String,
            category: String,
            price: Number,
            image: String,
            description: String,
            quantity: {
                type: Number,
                required: true,
                min: 1
            }
        }
    ],

    subtotal: {
        type: Number,
        required: true
    },

    total: {
        type: Number,
        required: true
    },

    orderDate: {
        type: Date,
        default: Date.now
    },

    // Order processing status
    status: {
        type: String,
        default: "Pending"
    }

}, { timestamps: true });

const Order = mongoose.model("Order", orderSchema);

export default Order;
