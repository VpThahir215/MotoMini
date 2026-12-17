
import mongoose from "mongoose";

const idempotencySchema = new mongoose.Schema({

    key: {
        type: String,
        required: true,
      
    },

    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true
    },

    status: {
        type: String,
        enum: ["Processing", "Completed", "Failed"],
        default: "Processing"
    },

    processingStartedAt: {
        type: Date,
        default: null
    },

    retryable: {
        type: Boolean,
        default: true
    },

    errorMessage: {
        type: String,
        default: null
    },

    razorpayOrderId: {
        type: String,
        default: null
    },

    razorpayOrder: {
        type: mongoose.Schema.Types.Mixed,
        default: null
    },

    response: {
        type: mongoose.Schema.Types.Mixed,
        default: null
    },
    requestHash: {
    type: String,
    required: true
},


}, { timestamps: true });
idempotencySchema.index(
    { user: 1, key: 1 },
    { unique: true }
);

const Idempotency = mongoose.model("Idempotency", idempotencySchema);

export default Idempotency;
