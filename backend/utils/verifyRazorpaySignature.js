
import { createHmac, timingSafeEqual } from "crypto";

export const verifyRazorpaySignature = (
    razorpayOrderId,
    razorpayPaymentId,
    razorpaySignature
) => {
    const keySecret = process.env.RAZORPAY_KEY_SECRET
        ?.trim()
        .replace(/^["']|["']$/g, "")
        .trim();

    if (!keySecret) {
        return false;
    }

    const generatedSignature = createHmac(
        "sha256",
        keySecret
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
