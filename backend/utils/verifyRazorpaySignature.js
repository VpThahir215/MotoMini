
import { createHmac, timingSafeEqual } from "crypto";

export const verifyRazorpaySignature = (
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature
) => {

    const generatedSignature = createHmac(
        "sha256",
        process.env.RAZORPAY_KEY_SECRET
    )
        .update(`${razorpayOrderId}|${razorpayPaymentId}`)
        .digest("hex");

    // Reject invalid signature formats
    if (
        typeof razorpaySignature !== "string" ||
        !/^[a-f0-9]{64}$/i.test(razorpaySignature)
    ) {
        return false;
    }

    // Compare signatures safely
    return timingSafeEqual(
        Buffer.from(generatedSignature, "hex"),
        Buffer.from(razorpaySignature, "hex")
    );
};
